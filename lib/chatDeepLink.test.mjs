import assert from 'node:assert/strict';
import test from 'node:test';

import { parseChatDeepLinkAction } from './chatDeepLink.ts';

test('parseChatDeepLinkAction fills prompt from search params without autosend by default', () => {
  assert.deepEqual(
    parseChatDeepLinkAction('https://chat.example.com/?prompt=hello%20world'),
    { prompt: 'hello world', autoSend: false }
  );
});

test('parseChatDeepLinkAction enables autosend only for autoSend=1', () => {
  assert.deepEqual(
    parseChatDeepLinkAction('https://chat.example.com/?prompt=hello&autoSend=1'),
    { prompt: 'hello', autoSend: true }
  );
  assert.deepEqual(
    parseChatDeepLinkAction('https://chat.example.com/?prompt=hello&autoSend=true'),
    { prompt: 'hello', autoSend: false }
  );
});

test('parseChatDeepLinkAction reads hash params when search params are absent', () => {
  assert.deepEqual(
    parseChatDeepLinkAction('https://chat.example.com/#prompt=hash%20prompt&autoSend=1'),
    { prompt: 'hash prompt', autoSend: true }
  );
});

test('parseChatDeepLinkAction prefers search params over hash params', () => {
  assert.deepEqual(
    parseChatDeepLinkAction('https://chat.example.com/?prompt=search#prompt=hash&autoSend=1'),
    { prompt: 'search', autoSend: false }
  );
});

test('parseChatDeepLinkAction ignores empty prompts and invalid urls', () => {
  assert.equal(parseChatDeepLinkAction('https://chat.example.com/?prompt=%20%20'), null);
  assert.equal(parseChatDeepLinkAction('not a url'), null);
});

test('web search applies to the first message or to a prefilled draft', () => {
  assert.deepEqual(
    parseChatDeepLinkAction('https://chat.example.com/?prompt=C%2B%2B%20%26%20中文&autoSend=1&webSearch=1'),
    { prompt: 'C++ & 中文', autoSend: true, webSearchEnabled: true }
  );
  assert.deepEqual(
    parseChatDeepLinkAction('https://chat.example.com/#?prompt=weather&webSearch=0'),
    { prompt: 'weather', autoSend: false, webSearchEnabled: false }
  );
  assert.deepEqual(
    parseChatDeepLinkAction('https://chat.example.com/#prompt=weather&webSearch=1'),
    { prompt: 'weather', autoSend: false, webSearchEnabled: true }
  );
});

test('only explicit search flags from the prompt source override the preset', () => {
  for (const url of [
    '?prompt=hello&webSearch=true',
    '?prompt=hello#webSearch=1&autoSend=1',
    '?webSearch=1&autoSend=1#prompt=hello',
  ]) {
    assert.deepEqual(parseChatDeepLinkAction('https://chat.example.com/' + url), {
      prompt: 'hello', autoSend: false,
    });
  }
  assert.equal(parseChatDeepLinkAction('https://chat.example.com/?webSearch=1&autoSend=1'), null);
  assert.equal(parseChatDeepLinkAction('https://chat.example.com/?prompt=%20&webSearch=1#prompt=hello'), null);
});
