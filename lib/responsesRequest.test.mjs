import assert from 'node:assert/strict';
import test from 'node:test';

import { convertToOpenAIMessages, streamChatCompletion } from './api.ts';
import {
  buildResponsesRequest,
  captureResponsesHistory,
  editMessageHistory,
  responsesOutputText,
} from './responsesRequest.ts';

const openAI = 'https://api.openai.com/v1';
const openRouter = 'https://openrouter.ai/api/v1';
const firstUser = {
  id: 'user-1', role: 'user', content: 'Remember Maple.', timestamp: 1,
  imageUrls: ['data:image/png;base64,AA==', 'data:image/png;base64,AQ=='],
};
const firstInput = {
  role: 'user',
  content: [
    { type: 'input_text', text: firstUser.content },
    ...firstUser.imageUrls.map(image_url => ({ type: 'input_image', image_url })),
  ],
};
const assistant = {
  id: 'a1', role: 'assistant', content: 'I will remember Maple.', timestamp: 2,
  responseId: 'legacy-response',
};
const followUp = { id: 'u2', role: 'user', content: 'What name?', timestamp: 3 };
const followUpInput = { role: 'user', content: followUp.content };
const assistantOutput = {
  type: 'message', role: 'assistant', id: 'msg_a1', status: 'completed',
  content: [{ type: 'output_text', text: assistant.content, annotations: [] }],
};
const options = {
  baseUrl: openAI, apiConfigId: 'config', conversationId: 'chat-1',
  model: 'gpt-5.6-sol', systemPrompt: 'Answer briefly.',
  parameters: { temperature: 0.5 }, messages: [firstUser],
};
const reasoning = { type: 'reasoning', id: 'rs_123', encrypted_content: 'opaque', summary: [] };
const search = { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: 'Maple' } };
const output = [
  reasoning, search,
  { ...assistantOutput, id: 'msg_original', phase: 'final_answer', content: [
    { type: 'output_text', text: assistant.content, annotations: [{ type: 'url_citation', url: 'https://example.com' }] },
  ] },
];
const saved = { ...assistant, responsesHistory: captureResponsesHistory(options, output) };

test('all Responses endpoints enforce stateless history even over preset parameters and legacy IDs', () => {
  const parameters = Object.freeze({
    temperature: 0.5, store: true, input: 'ignored', previous_response_id: 'old', conversation: 'conv_1',
  });
  const empty = { ...assistant, content: ' ', streamState: 'error' };
  for (const [baseUrl, routing] of [
    [openAI, { prompt_cache_key: 'chat-1' }],
    [` ${openRouter}/responses/ `, { session_id: 'chat-1' }],
    ['https://gateway.example/v1', {}],
  ]) {
    assert.deepEqual(buildResponsesRequest({
      ...options, baseUrl, parameters, messages: [firstUser, assistant, empty, followUp],
    }), {
      model: options.model, instructions: options.systemPrompt, store: false,
      temperature: 0.5, input: [firstInput, assistantOutput, followUpInput], ...routing,
    });
  }
});

test('explicit cache keys, sessions, policies, includes and reasoning settings survive unchanged', () => {
  for (const baseUrl of [openAI, openRouter]) {
    const parameters = Object.freeze({
      prompt_cache_key: 'custom', prompt_cache_options: { mode: 'explicit' },
      reasoning: { context: 'current_turn' }, include: ['reasoning.encrypted_content'],
    });
    const request = buildResponsesRequest({ ...options, baseUrl, parameters });
    assert.deepEqual(request, {
      model: options.model, instructions: options.systemPrompt, store: false, input: [firstInput], ...parameters,
    });
  }
  const preset = { session_id: 'user-session', cache_control: { type: 'ephemeral', ttl: '1h' } };
  const request = buildResponsesRequest({ ...options, baseUrl: openRouter, parameters: preset });
  assert.equal(request.session_id, preset.session_id);
  assert.deepEqual(request.cache_control, preset.cache_control);
});

test('replay is scoped to the originating endpoint, API configuration and model', () => {
  const messages = [firstUser, saved, followUp];
  const same = buildResponsesRequest({ ...options, baseUrl: `${openAI}/responses/`, messages });
  assert.deepEqual(same.input, [firstInput, ...output, followUpInput]);
  for (const change of [{ model: 'another' }, { apiConfigId: 'other' }, { baseUrl: openRouter }]) {
    assert.deepEqual(buildResponsesRequest({ ...options, ...change, messages }).input,
      [firstInput, assistantOutput, followUpInput]);
  }
  const legacy = { ...assistant, reasoningDetails: [reasoning] };
  assert.deepEqual(convertToOpenAIMessages([legacy, saved]), [
    { role: 'assistant', content: assistant.content }, { role: 'assistant', content: assistant.content },
  ]);
});

test('replay retains reasoning, phases and paired tool items in their original order', () => {
  const items = [
    { type: 'mcp_list_tools', id: 'mcpl_1', server_label: 'docs', tools: [] },
    reasoning,
    { type: 'mcp_call', id: 'mcp_1', status: 'completed', server_label: 'docs' },
    { ...search, id: 'ws_failed', status: 'failed' },
    search,
    { type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '{}' },
    { type: 'function_call_output', call_id: 'call_1', output: 'Maple' },
    { ...assistantOutput, phase: 'final_answer', created_by: 'test' },
  ];
  const messages = [{ ...assistant, responsesHistory: captureResponsesHistory(options, items) }];
  const { input } = buildResponsesRequest({ ...options, messages });
  assert.deepEqual(input, [...items.slice(0, -1), { ...assistantOutput, phase: 'final_answer' }]);
  assert.equal(items.at(-1).created_by, 'test');
});

test('editing invalidates only affected history and replay never restores old assistant text', () => {
  const messages = [firstUser, saved, followUp, { ...saved, id: 'a2' }];
  const edited = editMessageHistory(messages, 'u2', 'Changed');
  assert.equal(edited[1], saved);
  assert.equal(edited[3].responsesHistory, undefined);
  assert.deepEqual(buildResponsesRequest({ ...options, messages: edited }).input, [
    firstInput, ...output, { role: 'user', content: 'Changed' }, { ...assistantOutput, id: 'msg_a2' },
  ]);
  const replacement = editMessageHistory(messages, 'a1', 'Corrected');
  assert.equal(replacement[1].responsesHistory, undefined);
  assert.equal(replacement[3].responsesHistory, undefined);
  assert.equal(buildResponsesRequest({ ...options, messages: replacement }).input[1].content[0].text, 'Corrected');
  assert.equal(messages[3].responsesHistory, saved.responsesHistory);
});

test('partial turns, unsupported tools and stale output replay only the visible answer', () => {
  for (const message of [
    { ...saved, streamState: 'stopped' }, { ...saved, streamState: 'error' },
    { ...saved, responsesHistory: captureResponsesHistory(options, [reasoning, { ...assistantOutput, content: [] }]) },
    { ...saved, responsesHistory: captureResponsesHistory(options, [{ type: 'function_call', call_id: 'unanswered' }, ...output]) },
  ]) {
    assert.deepEqual(buildResponsesRequest({ ...options, messages: [message] }).input, [assistantOutput]);
  }
});

const sse = events => new Response(events.map(event =>
  `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n');

for (const useVercelServerProxy of [false, true]) {
  for (const [baseUrl, model, cacheKey] of [
    [openAI, options.model, 'prompt_cache_key'],
    [openRouter, 'anthropic/claude-sonnet-4.6', 'session_id'],
    [openRouter, 'openai/gpt-5.6-sol', 'session_id'],
  ]) {
    test(`${model} preserves the full prefix and cache settings via ${useVercelServerProxy ? 'proxy' : 'direct fetch'}`, async t => {
      const sent = [];
      const recorded = [];
      const errors = [];
      const usages = [];
      const requestOptions = { ...options, baseUrl, model };
      const streamOptions = { requestApi: 'responses', useVercelServerProxy, enableWebSearch: true };
      t.mock.method(globalThis, 'fetch', async (url, init) => {
        const envelope = JSON.parse(init.body);
        sent.push(useVercelServerProxy ? envelope.request : envelope);
        assert.equal(url, useVercelServerProxy ? '/api/chat/completions' : `${baseUrl}/responses`);
        return sse([
          { type: 'response.output_item.done', output_index: 0, item: { ...reasoning, encrypted_content: null } },
          { type: 'response.output_text.delta', delta: assistant.content },
          { type: 'response.completed', response: { output, usage: {
            input_tokens_details: { cached_tokens: sent.length === 1 ? 0 : 2048 },
          } } },
        ]);
      });
      const callbacks = {
        onMessage() {}, onComplete() {}, onError: error => errors.push(error),
        onResponsesOutput: items => recorded.push(items), onUsage: value => usages.push(value),
      };
      await streamChatCompletion(baseUrl, 'key', buildResponsesRequest(requestOptions), callbacks, streamOptions);
      assert.deepEqual(recorded, [output]);
      const history = captureResponsesHistory(requestOptions, recorded[0]);
      const messages = [firstUser, { ...assistant, responsesHistory: structuredClone(history) }, followUp];
      await streamChatCompletion(baseUrl, 'key', buildResponsesRequest({ ...requestOptions, messages }), callbacks, streamOptions);
      assert.deepEqual(errors, []);
      assert.equal(sent.length, 2);
      assert.equal(sent[0][cacheKey], options.conversationId);
      assert.equal(sent[0].store, false);
      assert.equal(sent[0].tools[0].type, baseUrl === openAI ? 'web_search' : 'openrouter:web_search');
      assert.deepEqual(sent[0].cache_control, model.startsWith('anthropic/') ? { type: 'ephemeral' } : undefined);
      assert.deepEqual(sent[1], { ...sent[0], input: [...sent[0].input, ...output, followUpInput] });
      assert.deepEqual(usages.map(usage => usage.cached_tokens), [0, 2048]);
    });
  }
}

test('item-only streams replay once in output order and incomplete responses do not save items', async t => {
  const events = output.map((item, output_index) => ({ type: 'response.output_item.done', item, output_index }));
  const recorded = [];
  const fetch = t.mock.method(globalThis, 'fetch', async () => sse(events.slice().reverse()));
  const send = () => streamChatCompletion(openAI, 'key', buildResponsesRequest(options), {
    onMessage() {}, onComplete() {}, onError: error => assert.fail(error),
    onResponsesOutput: items => recorded.push(items),
  }, { requestApi: 'responses' });
  await send();
  assert.deepEqual(recorded, [output]);
  assert.equal(responsesOutputText(recorded[0]), assistant.content);
  fetch.mock.mockImplementation(async () => sse([...events, { type: 'response.incomplete', response: { output } }]));
  await send();
  assert.equal(recorded.length, 1);
});
