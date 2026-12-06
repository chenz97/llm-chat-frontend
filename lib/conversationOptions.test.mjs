import assert from 'node:assert/strict';
import test from 'node:test';
import { streamChatCompletion } from './api.ts';
import { buildTextAudioChatCompletionRequest } from './audioChat.ts';
import {
  REASONING_EFFORT_OPTIONS,
  getConversationOptions,
  getPresetReasoningEffort,
  normalizeRequestParameters,
  resolveReasoningEffort,
  resolveWebSearchEnabled,
} from './conversationOptions.ts';

test('composer defaults use reasoning_effort before verbosity and accept saved JSON strings', () => {
  assert.equal(getPresetReasoningEffort(), 'none');
  assert.equal(getPresetReasoningEffort({ verbosity: 'low' }), 'low');
  assert.equal(getPresetReasoningEffort({ reasoning_effort: ' "xhigh" ' }), 'xhigh');
  assert.equal(getPresetReasoningEffort({ reasoning_effort: ' high ' }), 'high');
  assert.equal(getPresetReasoningEffort({ reasoning_effort: 'none', verbosity: 'max' }), 'none');
  assert.equal(getPresetReasoningEffort({ reasoning_effort: 'high', verbosity: 'low' }), 'high');
});

test('conversation overrides keep explicit false and none and do not leak into a new conversation', () => {
  const preset = { enableWebSearch: true, parameters: { reasoning_effort: 'high' } };
  const options = getConversationOptions({ webSearchEnabled: false, reasoningEffort: 'none' });
  assert.deepEqual(options, { webSearchEnabled: false, reasoningEffort: 'none' });
  assert.equal(resolveWebSearchEnabled(options, preset), false);
  assert.equal(resolveReasoningEffort(options, preset), 'none');
  assert.equal(resolveWebSearchEnabled({}, preset), true);
  assert.equal(resolveReasoningEffort({}, preset), 'high');
  assert.equal(resolveWebSearchEnabled(null), false);
  assert.equal(resolveReasoningEffort(null), 'none');
  assert.deepEqual(getConversationOptions({ reasoningEffort: 'invalid', webSearchEnabled: 'false' }), {});
});

for (const { value: effort } of REASONING_EFFORT_OPTIONS) {
  test(`conversation effort ${effort} uses the preset parameter name without changing the preset`, () => {
    for (const parameters of [
      { temperature: 0.5 },
      { reasoning_effort: 'low', temperature: 0.5 },
      { verbosity: 'medium', temperature: 0.5 },
      { reasoning_effort: 'low', verbosity: 'medium', temperature: 0.5 },
    ]) {
      const original = structuredClone(parameters);
      Object.freeze(parameters);
      const result = normalizeRequestParameters('chat_completions', parameters, { reasoningEffort: effort });
      const key = 'verbosity' in parameters && !('reasoning_effort' in parameters)
        ? 'verbosity' : 'reasoning_effort';
      const expected = { ...parameters };
      delete expected[key];
      if (effort === 'none') {
        delete expected.reasoning_effort;
        delete expected.verbosity;
      } else {
        expected[key] = effort;
      }
      assert.deepEqual(result, expected);
      assert.deepEqual(parameters, original);
    }
  });
}

test('unmodified preset fields and JSON-like custom parameters retain their existing request behavior', () => {
  assert.deepEqual(normalizeRequestParameters('chat_completions', {
    reasoning_effort: 'minimal', tools: '[{"type":"function"}]', temperature: '0.5',
    provider: '  custom provider  ',
  }), {
    reasoning_effort: 'minimal', tools: [{ type: 'function' }], temperature: 0.5,
    provider: '  custom provider  ',
  });
  assert.deepEqual(normalizeRequestParameters('chat_completions', { reasoning_effort: 'none' }), {});
  assert.deepEqual(normalizeRequestParameters('chat_completions', { verbosity: 'none' }), {});
});

test('Responses maps effort overrides and removes none while preserving other reasoning options', () => {
  const parameters = Object.freeze({
    reasoning_effort: 'low', reasoning: '{"effort":"medium","summary":"auto"}',
    max_tokens: '2000', stream_options: '{"include_usage":true}',
  });
  assert.deepEqual(normalizeRequestParameters('responses', parameters, { reasoningEffort: 'max' }), {
    reasoning: { effort: 'max', summary: 'auto' }, max_output_tokens: 2000,
  });
  assert.deepEqual(normalizeRequestParameters('responses', parameters, { reasoningEffort: 'none' }), {
    reasoning: { summary: 'auto' }, max_output_tokens: 2000,
  });
  assert.deepEqual(normalizeRequestParameters('responses', { reasoning: { effort: 'high' } }, { reasoningEffort: 'none' }), {});
  assert.deepEqual(normalizeRequestParameters('responses', parameters), {
    reasoning: { effort: 'low', summary: 'auto' }, max_output_tokens: 2000,
  });
  assert.deepEqual(normalizeRequestParameters('responses', {
    reasoning_effort: 'none', reasoning: { effort: 'high' },
  }), {});
  assert.deepEqual(normalizeRequestParameters('responses', { reasoning_effort: 'low' }), {
    reasoning: { effort: 'low' },
  });
  assert.deepEqual(normalizeRequestParameters('responses', { verbosity: 'low' }, { reasoningEffort: 'high' }), { verbosity: 'high' });
  assert.deepEqual(normalizeRequestParameters('responses', {
    verbosity: 'low', reasoning: { effort: 'high' },
  }, { reasoningEffort: 'none' }), {});
});

test('audio requests receive the same conversation effort and none behavior', () => {
  for (const reasoningEffort of ['none', 'xhigh']) {
    const parameters = normalizeRequestParameters('chat_completions', {
      verbosity: 'low', enable_thinking: false, reasoning: { enabled: false },
    }, { reasoningEffort });
    const request = buildTextAudioChatCompletionRequest({
      model: 'test-audio', messages: [], parameters,
    });
    assert.equal(request.verbosity, reasoningEffort === 'none' ? undefined : 'xhigh');
    assert.equal('reasoning_effort' in request, false);
    assert.equal(request.enable_thinking, reasoningEffort !== 'none');
    assert.deepEqual(request.reasoning, { enabled: reasoningEffort !== 'none' });
  }
});

test('explicit effort choices set existing thinking switches without mutating preset parameters', () => {
  const reasoning = Object.freeze({ enabled: false, summary: 'auto' });
  const parameters = Object.freeze({ enable_thinking: false, reasoning, temperature: 0.5 });
  for (const requestApi of ['chat_completions', 'responses']) {
    for (const { value: reasoningEffort } of REASONING_EFFORT_OPTIONS) {
      const result = normalizeRequestParameters(requestApi, parameters, { reasoningEffort });
      assert.equal(result.enable_thinking, reasoningEffort !== 'none');
      assert.equal(result.reasoning.enabled, reasoningEffort !== 'none');
      assert.equal(result.reasoning.summary, 'auto');
      assert.equal(result.temperature, 0.5);
      if (reasoningEffort === 'none') {
        assert.equal('reasoning_effort' in result, false);
        assert.equal('effort' in result.reasoning, false);
      }
    }
  }
  assert.equal(parameters.enable_thinking, false);
  assert.equal(reasoning.enabled, false);
});

test('thinking switches retain preset values until effort is explicitly selected', () => {
  const parameters = { reasoning_effort: 'high', enable_thinking: false, reasoning: { enabled: false } };
  for (const options of [{}, { webSearchEnabled: false }]) {
    const result = normalizeRequestParameters('responses', parameters, options);
    assert.equal(result.enable_thinking, false);
    assert.equal(result.reasoning.enabled, false);
  }
  const parametersWithoutSwitches = { reasoning: { summary: 'auto' } };
  const result = normalizeRequestParameters('responses', parametersWithoutSwitches, { reasoningEffort: 'high' });
  assert.equal('enable_thinking' in result, false);
  assert.equal('enabled' in result.reasoning, false);
});

test('thinking switches work with JSON parameter strings and verbosity presets', () => {
  const parameters = {
    verbosity: 'low', enable_thinking: 'false', reasoning: '{"enabled":false,"summary":"auto"}',
  };
  const result = normalizeRequestParameters('chat_completions', parameters, { reasoningEffort: 'max' });
  assert.deepEqual(result, {
    verbosity: 'max', enable_thinking: true, reasoning: { enabled: true, summary: 'auto' },
  });
  assert.equal(parameters.reasoning, '{"enabled":false,"summary":"auto"}');
});

test('none clears both effort parameters and disables existing true switches across request APIs', () => {
  const reasoning = Object.freeze({ enabled: true, effort: 'high', summary: 'auto' });
  const parameters = Object.freeze({
    reasoning_effort: 'high', verbosity: 'medium', enable_thinking: true, reasoning,
  });
  for (const requestApi of ['chat_completions', 'responses']) {
    assert.deepEqual(normalizeRequestParameters(requestApi, parameters, { reasoningEffort: 'none' }), {
      enable_thinking: false, reasoning: { enabled: false, summary: 'auto' },
    });
    assert.deepEqual(normalizeRequestParameters(requestApi, { temperature: 0.5 }, { reasoningEffort: 'none' }), {
      temperature: 0.5,
    });
    assert.deepEqual(normalizeRequestParameters(requestApi, {
      verbosity: 'high', enable_thinking: 'true', reasoning: '{"enabled":true,"summary":"auto"}',
    }, { reasoningEffort: 'none' }), {
      enable_thinking: false, reasoning: { enabled: false, summary: 'auto' },
    });
  }
  assert.equal(parameters.enable_thinking, true);
  assert.equal(parameters.verbosity, 'medium');
  assert.equal(reasoning.enabled, true);
  assert.equal(reasoning.effort, 'high');
});

for (const useVercelServerProxy of [false, true]) {
  test(`conversation settings reach the ${useVercelServerProxy ? 'proxy' : 'direct'} Responses request`, async (t) => {
    const tools = [
      { type: 'function', name: 'lookup', parameters: {} },
      { type: 'web_search', search_context_size: 'low' },
      { type: 'web_search_preview_2025_03_11' },
      { type: 'openrouter:web_search', parameters: { engine: 'exa' } },
    ];
    const preset = Object.freeze({
      enableWebSearch: true,
      parameters: { reasoning_effort: 'low', enable_thinking: false, reasoning: { enabled: false }, tools },
    });
    const sent = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      const body = JSON.parse(init.body);
      sent.push(useVercelServerProxy ? body.request : body);
      return new Response('data: [DONE]\n\n');
    });
    for (const options of [
      { webSearchEnabled: false, reasoningEffort: 'none' },
      { webSearchEnabled: true, reasoningEffort: 'xhigh' },
    ]) {
      const parameters = normalizeRequestParameters('responses', preset.parameters, options);
      await streamChatCompletion('https://api.openai.com/v1', 'synthetic', {
        model: 'test', input: [], ...parameters,
      }, {
        onMessage: () => {}, onComplete: () => {}, onError: error => { throw error; },
      }, {
        requestApi: 'responses', useVercelServerProxy,
        enableWebSearch: resolveWebSearchEnabled(options, preset),
      });
    }
    assert.deepEqual(sent[0].reasoning, { enabled: false });
    assert.equal(sent[0].enable_thinking, false);
    assert.equal('reasoning_effort' in sent[0], false);
    assert.deepEqual(sent[0].tools, [tools[0]]);
    assert.deepEqual(sent[1].reasoning, { enabled: true, effort: 'xhigh' });
    assert.equal(sent[1].enable_thinking, true);
    assert.deepEqual(sent[1].tools, tools);
    assert.deepEqual(preset.parameters, {
      reasoning_effort: 'low', enable_thinking: false, reasoning: { enabled: false }, tools,
    });
    assert.equal(preset.enableWebSearch, true);
  });
}
