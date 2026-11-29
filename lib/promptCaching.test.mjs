import assert from 'node:assert/strict';
import test from 'node:test';

import { streamChatCompletion } from './api.ts';
import { withPromptCaching } from './promptCaching.ts';

const baseUrl = 'https://openrouter.ai/api/v1';
const model = 'anthropic/claude-opus-5.5';
const cacheControl = { type: 'ephemeral' };
const options = { baseUrl, requestApi: 'chat_completions' };

test('Claude cache defaults accept official base URLs, full endpoints, and model variants', () => {
  for (const [requestApi, endpoint] of [
    ['chat_completions', '/chat/completions'],
    ['responses', '/responses'],
  ]) {
    for (const url of [baseUrl, `${baseUrl}/`, `${baseUrl}${endpoint}`, ` ${baseUrl}${endpoint}/ `]) {
      for (const modelId of [
        model, 'claude-opus-5.5',
        'anthropic/claude-sonnet-4.6', 'claude-sonnet-4.6',
        'anthropic/claude-haiku-4.5', 'claude-haiku-4.5',
        `${model}:thinking`, 'claude-opus-5.5:thinking',
        '~anthropic/claude-sonnet-latest', '~claude-sonnet-latest',
      ]) {
        const request = Object.freeze({ model: modelId, [requestApi === 'responses' ? 'input' : 'messages']: [] });
        assert.deepEqual(withPromptCaching(request, { baseUrl: url, requestApi }), {
          ...request, cache_control: cacheControl,
        });
      }
    }
  }
});

test('cache defaults leave other providers, models, and invalid endpoints unchanged', () => {
  const request = { model, messages: [] };
  for (const url of [
    '', 'not a URL', 'https://gateway.example/v1', 'https://api.openai.com/v1',
    'http://openrouter.ai/api/v1', 'https://openrouter.ai:8443/api/v1',
    'https://openrouter.ai.example.com/api/v1', 'https://openrouter.ai@proxy.example/api/v1',
    'https://user:password@openrouter.ai/api/v1', 'https://openrouter.ai/v1',
    `${baseUrl}?other=1`, `${baseUrl}#other`, `${baseUrl}/responses`,
  ]) {
    assert.equal(withPromptCaching(request, { ...options, baseUrl: url }), request, url);
  }
  for (const modelId of [
    'openai/gpt-5.2', 'gpt-5.2', 'google/gemini-2.5-pro', 'gemini-2.5-pro',
    'deepseek/deepseek-v3.2', 'openai/claude-opus-5.5', 'my-claude-opus-5.5',
    'anthropic/not-claude-opus-5.5', 'claude', 'anthropic/claude',
  ]) {
    const other = { ...request, model: modelId };
    assert.equal(withPromptCaching(other, options), other);
  }
});

test('manual cache controls and block breakpoints retain their policy and TTL', () => {
  for (const cache_control of [{ type: 'ephemeral', ttl: '1h' }, null]) {
    const request = { model, messages: [], cache_control };
    assert.equal(withPromptCaching(request, options), request);
  }

  const blocks = Array.from({ length: 4 }, (_, index) => ({
    type: 'text', text: `Reference ${index}`, cache_control: { type: 'ephemeral', ttl: '1h' },
  }));
  for (const fields of [
    { messages: [{ role: 'system', content: blocks }] },
    { messages: [], tools: [{ type: 'function', cache_control: cacheControl }] },
    { input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reference', prompt_cache_breakpoint: {} }] }] },
  ]) {
    const request = { model, ...fields };
    assert.equal(withPromptCaching(request, options), request);
  }
});

for (const [requestApi, modelId] of [
  ['chat_completions', model],
  ['chat_completions', 'claude-opus-5.5'],
  ['responses', model],
  ['responses', 'claude-opus-5.5'],
]) {
  for (const useVercelServerProxy of [false, true]) {
    test(`${requestApi} sends ${modelId} cache controls and reads write/hit usage via ${useVercelServerProxy ? 'proxy' : 'direct fetch'}`, async (t) => {
      const field = requestApi === 'responses' ? 'input' : 'messages';
      const request = {
        model: modelId,
        [field]: [{ role: 'user', content: 'Reference material' }],
        ...(requestApi === 'chat_completions' ? { stream_options: { include_usage: true } } : {}),
      };
      const original = structuredClone(request);
      const sent = [];
      const usages = [];
      const errors = [];
      const metadata = [];
      let completions = 0;

      t.mock.method(globalThis, 'fetch', async (url, init) => {
        const envelope = JSON.parse(init.body);
        const body = useVercelServerProxy ? envelope.request : envelope;
        sent.push(body);
        assert.equal(url, useVercelServerProxy ? '/api/chat/completions' : `${baseUrl}/${requestApi === 'responses' ? 'responses' : 'chat/completions'}`);
        assert.deepEqual(body.cache_control, cacheControl);
        assert.equal(body.model, modelId);
        assert.equal(body.stream, true);
        if (useVercelServerProxy) assert.equal(envelope.baseUrl, baseUrl);

        const details = sent.length === 1
          ? { cached_tokens: 0, cache_write_tokens: 5000 }
          : { cached_tokens: 5000, cache_write_tokens: 50 };
        const usage = requestApi === 'responses'
          ? { input_tokens: 5100, output_tokens: 10, input_tokens_details: details }
          : { prompt_tokens: 5100, completion_tokens: 10, prompt_tokens_details: details };
        const event = requestApi === 'responses'
          ? { type: 'response.completed', response: { usage } }
          : { choices: [], usage };
        return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
      });

      const callbacks = {
        onMessage: () => {},
        onUsage: (usage) => usages.push(usage),
        onResponseMetadata: (value) => metadata.push(value),
        onError: (error) => errors.push(error),
        onComplete: () => { completions += 1; },
      };
      const streamOptions = { requestApi, useVercelServerProxy };
      await streamChatCompletion(baseUrl, 'test-key', request, callbacks, streamOptions);
      const followUp = {
        ...request,
        [field]: [...request[field], { role: 'assistant', content: 'Ready.' }, { role: 'user', content: 'Summarize it.' }],
      };
      await streamChatCompletion(baseUrl, 'test-key', followUp, callbacks, streamOptions);

      assert.deepEqual(errors, []);
      assert.equal(completions, 2);
      assert.deepEqual(request, original);
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[1][field], followUp[field]);
      assert.deepEqual(usages.map(usage => [usage.cache_read_input_tokens, usage.cache_creation_input_tokens]), [
        [0, 5000], [5000, 50],
      ]);
      assert.equal(metadata.filter(value => value.cacheControl?.type === 'ephemeral').length, 2);
    });
  }
}

test('native cache usage keeps explicit zero values ahead of nested fallback values', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(`data: ${JSON.stringify({
    usage: {
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      prompt_tokens_details: { cached_tokens: 4000, cache_write_tokens: 5000 },
    },
  })}\n\ndata: [DONE]\n\n`));
  const usages = [];
  const errors = [];
  await streamChatCompletion(baseUrl, 'test-key', { model, messages: [] }, {
    onMessage: () => {},
    onUsage: (usage) => usages.push(usage),
    onError: (error) => errors.push(error),
    onComplete: () => {},
  });
  assert.deepEqual(errors, []);
  assert.equal(usages.length, 1);
  assert.equal(usages[0].cache_read_input_tokens, 0);
  assert.equal(usages[0].cache_creation_input_tokens, 0);
});
