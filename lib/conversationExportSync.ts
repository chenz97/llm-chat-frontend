// Connects the folder exporter to browser permissions, storage and UI events.

import { exportConversations } from './conversationExport.ts';
import type { ConversationExportResult } from './conversationExport.ts';
import {
  generateId,
  getConversationExportConfig,
  listConversationSummaries,
  readConversation,
  setConversationExportConfig,
} from './storage.ts';

export const CONVERSATION_EXPORT_STATUS_EVENT = 'conversationExportStatus';

export type ConversationExportStatus =
  | { state: 'unsupported' | 'disconnected' }
  | { state: 'needs-permission'; folder: string }
  | { state: 'connected'; folder: string; result?: ConversationExportResult }
  | { state: 'error'; folder: string; message: string };

// Permission methods and the picker are Chromium-only and missing from TypeScript's DOM types.
type WritableDirectory = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
};
type PickerWindow = Window & {
  showDirectoryPicker?: (options: { id: string; mode: 'readwrite' }) => Promise<WritableDirectory>;
};

const LOCK_NAME = 'llm-chat-conversation-export';

let lastStatus: ConversationExportStatus | null = null;

const publish = (status: ConversationExportStatus): ConversationExportStatus => {
  lastStatus = status;
  window.dispatchEvent(new CustomEvent(CONVERSATION_EXPORT_STATUS_EVENT, { detail: status }));
  return status;
};

export const getLastConversationExportStatus = () => lastStatus;

const isSupported = () => (
  typeof (window as PickerWindow).showDirectoryPicker === 'function' && 'locks' in navigator
);

export const runConversationExport = async (): Promise<ConversationExportStatus> => {
  if (!isSupported()) return publish({ state: 'unsupported' });

  let folder = '';
  try {
    // One tab writes at a time; a waiting tab then finds little or nothing left to do.
    return await navigator.locks.request(LOCK_NAME, async () => {
      const config = await getConversationExportConfig();
      if (!config?.directory) return publish({ state: 'disconnected' });
      const directory = config.directory as WritableDirectory;
      folder = directory.name;
      if (await directory.queryPermission({ mode: 'readwrite' }) !== 'granted') {
        return publish({ state: 'needs-permission', folder });
      }
      const result = await exportConversations({
        directory,
        owner: config.owner,
        listSummaries: listConversationSummaries,
        loadConversation: readConversation,
      });
      return publish({ state: 'connected', folder, result });
    });
  } catch (error) {
    console.error('Failed to export conversations:', error);
    return publish({
      state: 'error',
      folder,
      message: error instanceof Error ? error.message : 'Failed to export conversations.',
    });
  }
};

// Connecting and reconnecting must start from a click: Chrome requires a user gesture.
export const connectConversationExport = async (): Promise<ConversationExportStatus | null> => {
  let directory: WritableDirectory;
  try {
    directory = await (window as PickerWindow).showDirectoryPicker!({
      id: 'conversation-export',
      mode: 'readwrite',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
  await navigator.locks.request(LOCK_NAME, async () => {
    const config = await getConversationExportConfig();
    await setConversationExportConfig({ owner: config?.owner ?? generateId(), directory });
  });
  return runConversationExport();
};

export const reconnectConversationExport = async (): Promise<ConversationExportStatus> => {
  const config = await getConversationExportConfig();
  if (config?.directory) {
    await (config.directory as WritableDirectory).requestPermission({ mode: 'readwrite' });
  }
  return runConversationExport();
};

// Waits for a running export, so nothing is written after this returns.
export const disconnectConversationExport = async (): Promise<ConversationExportStatus> => (
  await navigator.locks.request(LOCK_NAME, async () => {
    const config = await getConversationExportConfig();
    // Keep the owner so that choosing the same folder again can still prune its files.
    if (config) await setConversationExportConfig({ owner: config.owner });
    return publish({ state: 'disconnected' });
  })
);
