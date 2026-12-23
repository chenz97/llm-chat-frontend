// Writes saved conversations to a local folder as small text-only JSON files.
// Media, raw responses, reasoning and API settings never leave the browser.

import type { Conversation, ConversationSummary } from '../types/index.ts';

export const CONVERSATION_EXPORT_FORMAT = 'llm-chat-conversation-export';
export const CONVERSATION_EXPORT_VERSION = 1;
export const CONVERSATION_EXPORT_MANIFEST = '_manifest.json';

interface ManifestEntry {
  title: string;
  updatedAt: number;
  // The browser profile that wrote the file. A profile only prunes its own files, so
  // reconnecting after browser data was cleared cannot erase earlier exports.
  owner: string;
}

interface Manifest {
  format: typeof CONVERSATION_EXPORT_FORMAT;
  version: typeof CONVERSATION_EXPORT_VERSION;
  syncedAt: number;
  conversations: Record<string, ManifestEntry>;
  // Files that still have to be deleted, kept so that a failed deletion is retried.
  pendingRemovals?: string[];
}

export interface ConversationExportResult {
  written: number;
  removed: number;
  total: number;
  syncedAt: number;
}

// Directory iteration is missing from TypeScript's DOM types.
type IterableDirectory = FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };

interface ExportConversationsInput {
  directory: FileSystemDirectoryHandle;
  owner: string;
  // Must reject on failure: an empty list means every conversation was deleted.
  listSummaries: () => Promise<ConversationSummary[]>;
  // Must reject on failure too: undefined means the conversation was just deleted.
  loadConversation: (id: string) => Promise<Conversation | undefined>;
}

const fileName = (id: string) => `${encodeURIComponent(id)}.json`;

export const toExportedConversation = (conversation: Conversation) => ({
  format: CONVERSATION_EXPORT_FORMAT,
  version: CONVERSATION_EXPORT_VERSION,
  id: conversation.id,
  title: conversation.title,
  createdAt: conversation.createdAt,
  updatedAt: conversation.updatedAt,
  messages: conversation.messages
    // Image-only questions stay, so that their answers are not read as answers to earlier ones.
    .filter((message) => message.role === 'user' || (message.role !== 'system' && message.content.trim()))
    .map((message) => ({
      id: message.id,
      role: message.role,
      text: message.content,
      timestamp: message.timestamp,
    })),
});

const writeJson = async (directory: FileSystemDirectoryHandle, name: string, value: unknown) => {
  const file = await directory.getFileHandle(name, { create: true });
  // Content replaces the old file only on close, so readers never see a partial file.
  const writable = await file.createWritable();
  try {
    await writable.write(JSON.stringify(value));
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
  await writable.close();
};

const isNotFound = (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError';

const readManifest = async (directory: FileSystemDirectoryHandle): Promise<Pick<Manifest, 'conversations' | 'pendingRemovals'>> => {
  let text: string;
  try {
    const file = await directory.getFileHandle(CONVERSATION_EXPORT_MANIFEST);
    text = await (await file.getFile()).text();
  } catch (error) {
    if (isNotFound(error)) return { conversations: {} };
    throw error;
  }
  try {
    const manifest = JSON.parse(text) as Partial<Manifest> | null;
    if (
      manifest?.format === CONVERSATION_EXPORT_FORMAT
      && manifest.version === CONVERSATION_EXPORT_VERSION
      && manifest.conversations
      && typeof manifest.conversations === 'object'
    ) {
      return { conversations: manifest.conversations, pendingRemovals: manifest.pendingRemovals };
    }
  } catch {
    // Reported below.
  }
  throw new Error(`${CONVERSATION_EXPORT_MANIFEST} in the selected folder is not a valid export manifest.`);
};

export const exportConversations = async ({
  directory,
  owner,
  listSummaries,
  loadConversation,
}: ExportConversationsInput): Promise<ConversationExportResult> => {
  const { conversations: previous, pendingRemovals = [] } = await readManifest(directory);
  const files = new Set<string>();
  for await (const name of (directory as IterableDirectory).keys()) files.add(name);
  const summaries = await listSummaries();
  const next: Manifest['conversations'] = { ...previous };
  let written = 0;

  for (const { id, title, updatedAt } of summaries) {
    const existing = previous[id];
    if (
      existing?.owner === owner && existing.updatedAt === updatedAt && existing.title === title
      && files.has(fileName(id))
    ) continue;
    // Load one conversation at a time: histories can hold large images and audio.
    const conversation = await loadConversation(id);
    if (!conversation) continue;
    await writeJson(directory, fileName(id), toExportedConversation(conversation));
    next[id] = { title: conversation.title, updatedAt: conversation.updatedAt, owner };
    written += 1;
  }

  const live = new Set(summaries.map((summary) => summary.id));
  const stale = Object.keys(previous).filter((id) => previous[id].owner === owner && !live.has(id));
  stale.forEach((id) => delete next[id]);

  // Always rewritten: syncedAt tells the reader how fresh the folder is.
  const syncedAt = Date.now();
  const removals = [...new Set([...pendingRemovals, ...stale])]
    .filter((id) => !(id in next) && files.has(fileName(id)));
  const manifest: Manifest = {
    format: CONVERSATION_EXPORT_FORMAT,
    version: CONVERSATION_EXPORT_VERSION,
    syncedAt,
    conversations: next,
  };
  await writeJson(
    directory,
    CONVERSATION_EXPORT_MANIFEST,
    removals.length ? { ...manifest, pendingRemovals: removals } : manifest,
  );

  for (const id of removals) {
    try {
      await directory.removeEntry(fileName(id));
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  return { written, removed: stale.length, total: Object.keys(next).length, syncedAt };
};
