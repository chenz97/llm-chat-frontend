import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportConversations } from './conversationExport.ts';

function createDirectory() {
  const files = new Map();
  const notFound = () => new DOMException('missing', 'NotFoundError');
  return {
    files,
    async* keys() { yield* [...files.keys()]; },
    json: (name) => JSON.parse(files.get(name)),
    async getFileHandle(name, options) {
      if (!files.has(name) && !options?.create) throw notFound();
      return {
        getFile: async () => ({ text: async () => files.get(name) }),
        createWritable: async () => {
          let content = '';
          return {
            write: async (value) => { content += value; },
            close: async () => { files.set(name, content); },
            abort: async () => {},
          };
        },
      };
    },
    async removeEntry(name) {
      if (!files.delete(name)) throw notFound();
    },
  };
}

const conversation = (id, updatedAt = 1, title = id) => ({
  id, title, updatedAt, createdAt: 1, apiConfigId: 'secret-config',
  messages: [
    { id: 's', role: 'system', content: 'system prompt', timestamp: 1 },
    {
      id: 'u', role: 'user', content: 'question', timestamp: 2,
      imageUrls: ['data:image/png;base64,secret-image'],
      audioRecords: [{ data: 'secret-audio' }],
    },
    { id: 'a', role: 'assistant', content: 'answer', reasoning: 'secret-reasoning', rawResponse: 'secret-raw', timestamp: 3 },
    { id: 'empty', role: 'assistant', content: '', timestamp: 4 },
  ],
});

function exporter(directory, conversations, owner = 'me') {
  const loaded = [];
  const run = () => exportConversations({
    directory,
    owner,
    listSummaries: async () => conversations.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
    loadConversation: async (id) => {
      loaded.push(id);
      return conversations.find((item) => item.id === id);
    },
  });
  return { run, loaded };
}

test('exports text only', async () => {
  const directory = createDirectory();
  await exporter(directory, [conversation('a')]).run();
  assert.deepEqual(directory.json('a.json').messages, [
    { id: 'u', role: 'user', text: 'question', timestamp: 2 },
    { id: 'a', role: 'assistant', text: 'answer', timestamp: 3 },
  ]);
  assert.ok(!directory.files.get('a.json').includes('secret'));
});

test('writes only changed, renamed and deleted conversations', async () => {
  const directory = createDirectory();
  const conversations = [conversation('a'), conversation('b'), conversation('c')];
  const { run, loaded } = exporter(directory, conversations);
  assert.equal((await run()).written, 3);

  loaded.length = 0;
  assert.equal((await run()).written, 0);
  assert.deepEqual(loaded, []);

  conversations[0] = conversation('a', 2);
  conversations[1] = conversation('b', 1, 'Renamed');
  conversations.pop();
  const result = await run();
  assert.deepEqual([result.written, result.removed, result.total], [2, 1, 2]);
  assert.equal(directory.json('b.json').title, 'Renamed');
  assert.deepEqual([...directory.files.keys()].sort(), ['_manifest.json', 'a.json', 'b.json']);
});

test('a new browser profile keeps files written by an earlier one', async () => {
  const directory = createDirectory();
  await exporter(directory, [conversation('old')], 'before').run();
  const { run } = exporter(directory, [conversation('new')], 'after');
  assert.equal((await run()).removed, 0);
  assert.deepEqual(Object.keys(directory.json('_manifest.json').conversations).sort(), ['new', 'old']);
});

test('retries a failed deletion and restores a missing file', async () => {
  const directory = createDirectory();
  const conversations = [conversation('a'), conversation('b')];
  const { run } = exporter(directory, conversations);
  await run();

  conversations.pop();
  directory.files.delete('a.json');
  const { removeEntry } = directory;
  directory.removeEntry = async () => { throw new Error('locked'); };
  await assert.rejects(run(), /locked/);
  assert.ok(directory.files.has('a.json') && directory.files.has('b.json'));

  directory.removeEntry = removeEntry;
  await run();
  assert.ok(!directory.files.has('b.json'));
  await run();
  assert.equal(directory.json('_manifest.json').pendingRemovals, undefined);
});

test('a failed read never deletes exported files', async () => {
  const directory = createDirectory();
  const conversations = [conversation('a')];
  await exporter(directory, conversations).run();
  await assert.rejects(exportConversations({
    directory,
    owner: 'me',
    listSummaries: async () => { throw new Error('IndexedDB failed'); },
    loadConversation: async () => undefined,
  }));
  assert.ok(directory.files.has('a.json'));

  directory.files.set('_manifest.json', 'broken');
  await assert.rejects(exporter(directory, conversations).run(), /not a valid export manifest/);
});
