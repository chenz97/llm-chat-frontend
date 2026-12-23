import type { ApiConfig, AssistantPreset, Conversation, ConversationExportConfig, ConversationOptions, ConversationSummary, ChatMessage, SettingsSyncConfig } from '@/types';
import { indexConversation, matchesConversationIndex, summarizeConversation } from './conversationIndex.ts';
import type { ConversationIndexEntry } from './conversationIndex.ts';
import { sortByOrder } from './sortOrder.ts';

const STORAGE_KEYS = {
  API_CONFIGS: 'llm_chat_api_configs',
  ASSISTANT_PRESETS: 'llm_chat_assistant_presets',
  ASSISTANT_PRESETS_MIGRATION_NOTICE: 'llm_chat_assistant_presets_migration_notice',
  DEFAULT_PRESET_ID: 'llm_chat_default_preset_id',
  SETTINGS_SYNC_CONFIG: 'llm_chat_settings_sync_config',
} as const;

const DB_CONFIG = {
  NAME: 'llm_chat_db',
  VERSION: 4,
} as const;

const DB_OPEN_TIMEOUT = 2000;

const DB_STORES = {
  API_CONFIGS: 'api_configs',
  CONVERSATIONS: 'conversations',
  CONVERSATION_INDEX: 'conversation_index',
  ASSISTANT_PRESETS: 'assistant_presets',
  META: 'meta',
} as const;

const META_KEYS = {
  CURRENT_CONVERSATION_ID: 'current_conversation_id',
  DEFAULT_PRESET_ID: 'default_preset_id',
  CONVERSATION_EXPORT: 'conversation_export',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;
let didNotifyAssistantPresetsMigration = false;

// Generic storage helpers
function getFromStorage<T>(key: string, defaultValue: T): T {
  if (typeof window === 'undefined') return defaultValue;

  try {
    const item = localStorage.getItem(key);
    return item ? JSON.parse(item) : defaultValue;
  } catch (error) {
    console.error(`Error reading from localStorage (${key}):`, error);
    return defaultValue;
  }
}

function saveToStorage<T>(key: string, value: T): boolean {
  if (typeof window === 'undefined') return false;

  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.error(`Error saving to localStorage (${key}):`, error);
    return false;
  }
}

function isIndexedDbAvailable(): boolean {
  return typeof window !== 'undefined' && typeof indexedDB !== 'undefined';
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

function transactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
  });
}

function openDb(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('IndexedDB is not available'));
  }

  if (dbPromise) return dbPromise;

  const openWithVersion = (version?: number) => new Promise<IDBDatabase>((resolve, reject) => {
    const request = version === undefined
      ? indexedDB.open(DB_CONFIG.NAME)
      : indexedDB.open(DB_CONFIG.NAME, version);
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('IndexedDB open timed out'));
    }, DB_OPEN_TIMEOUT);

    const finalize = (db?: IDBDatabase) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (db) {
        db.onversionchange = () => db.close();
      }
    };

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DB_STORES.API_CONFIGS)) {
        db.createObjectStore(DB_STORES.API_CONFIGS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(DB_STORES.CONVERSATIONS)) {
        db.createObjectStore(DB_STORES.CONVERSATIONS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(DB_STORES.ASSISTANT_PRESETS)) {
        db.createObjectStore(DB_STORES.ASSISTANT_PRESETS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(DB_STORES.META)) {
        db.createObjectStore(DB_STORES.META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(DB_STORES.CONVERSATION_INDEX)) {
        const index = db.createObjectStore(DB_STORES.CONVERSATION_INDEX, { keyPath: 'id' });
        const cursorRequest = request.transaction!.objectStore(DB_STORES.CONVERSATIONS).openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          index.put(indexConversation(cursor.value));
          cursor.continue();
        };
      }
      // Large histories can take longer to migrate than a normal database open.
      window.clearTimeout(timer);
    };

    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        db.close();
        return;
      }
      finalize(db);
      resolve(db);
    };
    request.onerror = () => {
      finalize();
      reject(request.error || new Error('IndexedDB open failed'));
    };
    request.onblocked = () => {
      finalize();
      reject(new Error('IndexedDB open blocked'));
    };
  });

  dbPromise = (async () => {
    try {
      return await openWithVersion(DB_CONFIG.VERSION);
    } catch {
      try {
        return await openWithVersion();
      } catch (fallbackError) {
        dbPromise = null;
        throw fallbackError;
      }
    }
  })();

  return dbPromise;
}

// API Configs
function clearApiConfigsStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEYS.API_CONFIGS);
  } catch (error) {
    console.error(`Error clearing localStorage (${STORAGE_KEYS.API_CONFIGS}):`, error);
  }
}

async function migrateApiConfigsToStore(store: IDBObjectStore): Promise<boolean> {
  const fallback = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, []);
  if (fallback.length === 0) return false;

  const count = await requestToPromise(store.count());
  if (count > 0) return false;

  fallback.forEach((config) => {
    store.put(config);
  });

  return true;
}

export async function getApiConfigs(): Promise<ApiConfig[]> {
  return sortByOrder(await loadApiConfigs());
}

async function loadApiConfigs(): Promise<ApiConfig[]> {
  const fallback = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, []);

  if (!isIndexedDbAvailable()) return fallback;

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.API_CONFIGS)) {
      return fallback;
    }
    const tx = db.transaction(DB_STORES.API_CONFIGS, 'readonly');
    const store = tx.objectStore(DB_STORES.API_CONFIGS);
    const result = await requestToPromise(store.getAll());
    await transactionComplete(tx);
    const configs = Array.isArray(result) ? result : [];

    if (configs.length > 0) {
      return configs;
    }

    if (fallback.length > 0) {
      await setApiConfigs(fallback);
    }

    return fallback;
  } catch (error) {
    console.error('Error loading API configs from IndexedDB:', error);
    return fallback;
  }
}

export async function setApiConfigs(configs: ApiConfig[]): Promise<boolean> {
  if (!isIndexedDbAvailable()) {
    return saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
  }

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.API_CONFIGS)) {
      return saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
    }
    const tx = db.transaction(DB_STORES.API_CONFIGS, 'readwrite');
    const store = tx.objectStore(DB_STORES.API_CONFIGS);

    store.clear();
    configs.forEach((config) => {
      store.put(config);
    });

    await transactionComplete(tx);
    clearApiConfigsStorage();
    return true;
  } catch (error) {
    console.error('Error saving API configs to IndexedDB:', error);
    return saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
  }
}

export async function saveApiConfig(config: ApiConfig): Promise<boolean> {
  if (!isIndexedDbAvailable()) {
    const configs = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, []);
    const index = configs.findIndex(c => c.id === config.id);

    if (index >= 0) {
      configs[index] = config;
    } else {
      configs.push(config);
    }

    return saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
  }

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.API_CONFIGS)) {
      const configs = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, []);
      const index = configs.findIndex(c => c.id === config.id);

      if (index >= 0) {
        configs[index] = config;
      } else {
        configs.push(config);
      }

      return saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
    }
    const tx = db.transaction(DB_STORES.API_CONFIGS, 'readwrite');
    const store = tx.objectStore(DB_STORES.API_CONFIGS);
    await migrateApiConfigsToStore(store);
    store.put(config);
    await transactionComplete(tx);
    clearApiConfigsStorage();
    return true;
  } catch (error) {
    console.error('Error saving API config to IndexedDB:', error);
    const configs = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, []);
    const index = configs.findIndex(c => c.id === config.id);

    if (index >= 0) {
      configs[index] = config;
    } else {
      configs.push(config);
    }

    return saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
  }
}

export async function deleteApiConfig(id: string): Promise<boolean> {
  let removed = false;

  if (!isIndexedDbAvailable()) {
    const configs = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, [])
      .filter(c => c.id !== id);
    removed = saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
  } else {
    try {
      const db = await openDb();
      if (!hasStore(db, DB_STORES.API_CONFIGS)) {
        const configs = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, [])
          .filter(c => c.id !== id);
        removed = saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
        return removed;
      }
      const tx = db.transaction(DB_STORES.API_CONFIGS, 'readwrite');
      const store = tx.objectStore(DB_STORES.API_CONFIGS);
      await migrateApiConfigsToStore(store);
      store.delete(id);
      await transactionComplete(tx);
      clearApiConfigsStorage();
      removed = true;
    } catch (error) {
      console.error('Error deleting API config from IndexedDB:', error);
      const configs = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, [])
        .filter(c => c.id !== id);
      removed = saveToStorage(STORAGE_KEYS.API_CONFIGS, configs);
    }
  }

  return removed;
}

export async function getApiConfig(id: string): Promise<ApiConfig | undefined> {
  if (!isIndexedDbAvailable()) {
    return getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, [])
      .find(c => c.id === id);
  }

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.API_CONFIGS)) {
      return getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, [])
        .find(c => c.id === id);
    }
    const tx = db.transaction(DB_STORES.API_CONFIGS, 'readonly');
    const store = tx.objectStore(DB_STORES.API_CONFIGS);
    const result = await requestToPromise<ApiConfig | undefined>(store.get(id));
    await transactionComplete(tx);
    if (result) return result;

    const fallback = getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, []);
    if (fallback.length > 0) {
      await setApiConfigs(fallback);
    }
    return fallback.find(c => c.id === id);
  } catch (error) {
    console.error('Error loading API config from IndexedDB:', error);
    return getFromStorage<ApiConfig[]>(STORAGE_KEYS.API_CONFIGS, [])
      .find(c => c.id === id);
  }
}

// Assistant Presets
function clearAssistantPresetsStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEYS.ASSISTANT_PRESETS);
  } catch (error) {
    console.error(`Error clearing localStorage (${STORAGE_KEYS.ASSISTANT_PRESETS}):`, error);
  }
}

function clearDefaultPresetStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEYS.DEFAULT_PRESET_ID);
  } catch (error) {
    console.error(`Error clearing localStorage (${STORAGE_KEYS.DEFAULT_PRESET_ID}):`, error);
  }
}

function markAssistantPresetsMigrated(): void {
  if (typeof window === 'undefined') return;

  try {
    localStorage.setItem(STORAGE_KEYS.ASSISTANT_PRESETS_MIGRATION_NOTICE, '1');
  } catch (error) {
    console.error('Error saving assistant preset migration notice:', error);
  }

  if (!didNotifyAssistantPresetsMigration) {
    didNotifyAssistantPresetsMigration = true;
    window.dispatchEvent(new Event('assistantPresetsMigrated'));
  }
}

async function migrateAssistantPresetsToStore(store: IDBObjectStore): Promise<boolean> {
  const fallback = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, []);
  if (fallback.length === 0) return false;

  const count = await requestToPromise(store.count());
  if (count > 0) return false;

  fallback.forEach((preset) => {
    store.put(preset);
  });

  return true;
}

function hasStore(db: IDBDatabase, storeName: string): boolean {
  return db.objectStoreNames.contains(storeName);
}

export async function getAssistantPresets(): Promise<AssistantPreset[]> {
  return sortByOrder(await loadAssistantPresets());
}

async function loadAssistantPresets(): Promise<AssistantPreset[]> {
  const fallback = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, []);

  if (!isIndexedDbAvailable()) return fallback;

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.ASSISTANT_PRESETS)) {
      return fallback;
    }
    const tx = db.transaction(DB_STORES.ASSISTANT_PRESETS, 'readonly');
    const store = tx.objectStore(DB_STORES.ASSISTANT_PRESETS);
    const result = await requestToPromise(store.getAll());
    await transactionComplete(tx);
    const presets = Array.isArray(result) ? result : [];

    if (presets.length > 0) {
      return presets;
    }

    if (fallback.length > 0) {
      const migrated = await setAssistantPresets(fallback);
      if (migrated) {
        markAssistantPresetsMigrated();
      }
    }

    return fallback;
  } catch (error) {
    console.error('Error loading assistant presets from IndexedDB:', error);
    return fallback;
  }
}

export async function setAssistantPresets(presets: AssistantPreset[]): Promise<boolean> {
  if (!isIndexedDbAvailable()) {
    return saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
  }

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.ASSISTANT_PRESETS)) {
      return saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
    }
    const tx = db.transaction(DB_STORES.ASSISTANT_PRESETS, 'readwrite');
    const store = tx.objectStore(DB_STORES.ASSISTANT_PRESETS);

    store.clear();
    presets.forEach((preset) => {
      store.put(preset);
    });

    await transactionComplete(tx);
    clearAssistantPresetsStorage();
    return true;
  } catch (error) {
    console.error('Error saving assistant presets to IndexedDB:', error);
    return saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
  }
}

export async function saveAssistantPreset(preset: AssistantPreset): Promise<boolean> {
  if (!isIndexedDbAvailable()) {
    const presets = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, []);
    const index = presets.findIndex(p => p.id === preset.id);

    if (index >= 0) {
      presets[index] = preset;
    } else {
      presets.push(preset);
    }

    return saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
  }

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.ASSISTANT_PRESETS)) {
      const presets = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, []);
      const index = presets.findIndex(p => p.id === preset.id);

      if (index >= 0) {
        presets[index] = preset;
      } else {
        presets.push(preset);
      }

      return saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
    }
    const tx = db.transaction(DB_STORES.ASSISTANT_PRESETS, 'readwrite');
    const store = tx.objectStore(DB_STORES.ASSISTANT_PRESETS);
    const didMigrate = await migrateAssistantPresetsToStore(store);
    store.put(preset);
    await transactionComplete(tx);
    clearAssistantPresetsStorage();
    if (didMigrate) {
      markAssistantPresetsMigrated();
    }
    return true;
  } catch (error) {
    console.error('Error saving assistant preset to IndexedDB:', error);
    const presets = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, []);
    const index = presets.findIndex(p => p.id === preset.id);

    if (index >= 0) {
      presets[index] = preset;
    } else {
      presets.push(preset);
    }

    return saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
  }
}

export async function deleteAssistantPreset(id: string): Promise<boolean> {
  let removed = false;

  if (!isIndexedDbAvailable()) {
    const presets = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, [])
      .filter(p => p.id !== id);
    removed = saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
  } else {
    try {
      const db = await openDb();
      if (!hasStore(db, DB_STORES.ASSISTANT_PRESETS)) {
        const presets = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, [])
          .filter(p => p.id !== id);
        removed = saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
        if (removed) {
          const defaultPresetId = await getDefaultPresetId();
          if (defaultPresetId === id) {
            await setDefaultPresetId(null);
          }
        }
        return removed;
      }
      const tx = db.transaction(DB_STORES.ASSISTANT_PRESETS, 'readwrite');
      const store = tx.objectStore(DB_STORES.ASSISTANT_PRESETS);
      const didMigrate = await migrateAssistantPresetsToStore(store);
      store.delete(id);
      await transactionComplete(tx);
      clearAssistantPresetsStorage();
      if (didMigrate) {
        markAssistantPresetsMigrated();
      }
      removed = true;
    } catch (error) {
      console.error('Error deleting assistant preset from IndexedDB:', error);
      const presets = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, [])
        .filter(p => p.id !== id);
      removed = saveToStorage(STORAGE_KEYS.ASSISTANT_PRESETS, presets);
    }
  }

  // Clear default if deleting default preset
  if (removed) {
    const defaultPresetId = await getDefaultPresetId();
    if (defaultPresetId === id) {
      await setDefaultPresetId(null);
    }
  }

  return removed;
}

export async function getAssistantPreset(id: string): Promise<AssistantPreset | undefined> {
  if (!isIndexedDbAvailable()) {
    return getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, [])
      .find(p => p.id === id);
  }

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.ASSISTANT_PRESETS)) {
      return getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, [])
        .find(p => p.id === id);
    }
    const tx = db.transaction(DB_STORES.ASSISTANT_PRESETS, 'readonly');
    const store = tx.objectStore(DB_STORES.ASSISTANT_PRESETS);
    const result = await requestToPromise<AssistantPreset | undefined>(store.get(id));
    await transactionComplete(tx);
    if (result) return result;

    const fallback = getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, []);
    if (fallback.length > 0) {
      const migrated = await setAssistantPresets(fallback);
      if (migrated) {
        markAssistantPresetsMigrated();
      }
    }
    return fallback.find(p => p.id === id);
  } catch (error) {
    console.error('Error loading assistant preset from IndexedDB:', error);
    return getFromStorage<AssistantPreset[]>(STORAGE_KEYS.ASSISTANT_PRESETS, [])
      .find(p => p.id === id);
  }
}

export function hasAssistantPresetsMigrationNotice(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(STORAGE_KEYS.ASSISTANT_PRESETS_MIGRATION_NOTICE) === '1';
  } catch (error) {
    console.error('Error reading assistant preset migration notice:', error);
    return false;
  }
}

export function clearAssistantPresetsMigrationNotice(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEYS.ASSISTANT_PRESETS_MIGRATION_NOTICE);
  } catch (error) {
    console.error('Error clearing assistant preset migration notice:', error);
  }
}

// Default Preset
export async function getDefaultPresetId(): Promise<string | null> {
  const fallback = getFromStorage<string | null>(STORAGE_KEYS.DEFAULT_PRESET_ID, null);

  if (!isIndexedDbAvailable()) return fallback;

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.META)) {
      return fallback;
    }
    const tx = db.transaction(DB_STORES.META, 'readonly');
    const store = tx.objectStore(DB_STORES.META);
    const entry = await requestToPromise<{ key: string; value: string } | undefined>(
      store.get(META_KEYS.DEFAULT_PRESET_ID)
    );
    await transactionComplete(tx);
    if (entry?.value) return entry.value;

    if (fallback) {
      await setDefaultPresetId(fallback);
    }
    return fallback;
  } catch (error) {
    console.error('Error loading default preset id from IndexedDB:', error);
    return fallback;
  }
}

export async function setDefaultPresetId(id: string | null): Promise<void> {
  if (!isIndexedDbAvailable()) {
    saveToStorage(STORAGE_KEYS.DEFAULT_PRESET_ID, id);
    return;
  }

  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.META)) {
      saveToStorage(STORAGE_KEYS.DEFAULT_PRESET_ID, id);
      return;
    }
    const tx = db.transaction(DB_STORES.META, 'readwrite');
    const store = tx.objectStore(DB_STORES.META);

    if (id === null) {
      store.delete(META_KEYS.DEFAULT_PRESET_ID);
    } else {
      store.put({ key: META_KEYS.DEFAULT_PRESET_ID, value: id });
    }

    await transactionComplete(tx);
    clearDefaultPresetStorage();
  } catch (error) {
    console.error('Error saving default preset id to IndexedDB:', error);
    saveToStorage(STORAGE_KEYS.DEFAULT_PRESET_ID, id);
  }
}

// Conversations
export async function getConversationSummaries(query = ''): Promise<ConversationSummary[]> {
  if (!isIndexedDbAvailable()) return [];

  try {
    return await listConversationSummaries(query);
  } catch (error) {
    console.error('Error loading conversation summaries from IndexedDB:', error);
    return [];
  }
}

// Rejects on failure, for callers that must not mistake an error for an empty history.
export async function listConversationSummaries(query = ''): Promise<ConversationSummary[]> {
  const db = await openDb();
  const hasIndex = hasStore(db, DB_STORES.CONVERSATION_INDEX);
  const tx = db.transaction(hasIndex ? DB_STORES.CONVERSATION_INDEX : DB_STORES.CONVERSATIONS, 'readonly');
  const done = transactionComplete(tx);
  const store = tx.objectStore(hasIndex ? DB_STORES.CONVERSATION_INDEX : DB_STORES.CONVERSATIONS);
  const summaries: ConversationSummary[] = [];
  const request = store.openCursor();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const entry: ConversationIndexEntry = hasIndex ? cursor.value : indexConversation(cursor.value);
    if (matchesConversationIndex(entry, query)) {
      // Never retain search text or message payloads in the sidebar.
      summaries.push(summarizeConversation(entry));
    }
    cursor.continue();
  };
  await done;
  return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getConversationSummary(id: string): Promise<ConversationSummary | undefined> {
  if (!isIndexedDbAvailable()) return undefined;
  try {
    const db = await openDb();
    if (!hasStore(db, DB_STORES.CONVERSATION_INDEX)) {
      const conversation = await getConversation(id);
      return conversation ? summarizeConversation(conversation) : undefined;
    }
    const tx = db.transaction(DB_STORES.CONVERSATION_INDEX, 'readonly');
    const done = transactionComplete(tx);
    const entry = await requestToPromise<ConversationIndexEntry | undefined>(
      tx.objectStore(DB_STORES.CONVERSATION_INDEX).get(id)
    );
    await done;
    return entry ? summarizeConversation(entry) : undefined;
  } catch (error) {
    console.error('Error loading conversation summary from IndexedDB:', error);
    return undefined;
  }
}

function conversationWriteTransaction(db: IDBDatabase): IDBTransaction {
  return db.transaction(
    hasStore(db, DB_STORES.CONVERSATION_INDEX)
      ? [DB_STORES.CONVERSATIONS, DB_STORES.CONVERSATION_INDEX]
      : DB_STORES.CONVERSATIONS,
    'readwrite'
  );
}

function putConversation(tx: IDBTransaction, conversation: Conversation): void {
  tx.objectStore(DB_STORES.CONVERSATIONS).put(conversation);
  if (tx.objectStoreNames.contains(DB_STORES.CONVERSATION_INDEX)) {
    tx.objectStore(DB_STORES.CONVERSATION_INDEX).put(indexConversation(conversation));
  }
}

export async function getConversations(): Promise<Conversation[]> {
  if (!isIndexedDbAvailable()) return [];

  try {
    const db = await openDb();
    const tx = db.transaction(DB_STORES.CONVERSATIONS, 'readonly');
    const store = tx.objectStore(DB_STORES.CONVERSATIONS);
    const result = await requestToPromise(store.getAll());
    await transactionComplete(tx);
    return Array.isArray(result) ? result : [];
  } catch (error) {
    console.error('Error loading conversations from IndexedDB:', error);
    return [];
  }
}

export async function saveConversation(conversation: Conversation): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;

  try {
    const db = await openDb();
    const tx = conversationWriteTransaction(db);
    const store = tx.objectStore(tx.objectStoreNames.contains(DB_STORES.CONVERSATION_INDEX)
      ? DB_STORES.CONVERSATION_INDEX
      : DB_STORES.CONVERSATIONS);
    const existing = await requestToPromise<ConversationSummary | undefined>(store.get(conversation.id));

    const payload = {
      ...conversation,
      // A response can finish with a snapshot captured before a title or option change.
      ...(existing?.isTitleEdited ? { title: existing.title, isTitleEdited: true } : {}),
      ...(existing?.webSearchEnabled !== undefined
        ? { webSearchEnabled: existing.webSearchEnabled }
        : {}),
      ...(existing?.reasoningEffort !== undefined
        ? { reasoningEffort: existing.reasoningEffort }
        : {}),
      updatedAt: Date.now(),
    };

    putConversation(tx, payload);
    await transactionComplete(tx);
    return true;
  } catch (error) {
    console.error('Error saving conversation to IndexedDB:', error);
    return false;
  }
}

export async function updateConversationOptions(
  conversationId: string,
  options: ConversationOptions,
  fallbackConversation?: Conversation
): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;

  try {
    const db = await openDb();
    const tx = conversationWriteTransaction(db);
    const store = tx.objectStore(DB_STORES.CONVERSATIONS);
    const existing = await requestToPromise<Conversation | undefined>(store.get(conversationId));
    const base = existing ?? (fallbackConversation?.id === conversationId ? fallbackConversation : null);

    if (!base) {
      await transactionComplete(tx);
      return false;
    }

    putConversation(tx, {
      ...base,
      ...options,
      updatedAt: Date.now(),
    });
    await transactionComplete(tx);
    return true;
  } catch (error) {
    console.error('Error updating conversation options in IndexedDB:', error);
    return false;
  }
}

export async function renameConversation(conversationId: string, title: string): Promise<boolean> {
  const trimmedTitle = title.trim();
  if (!trimmedTitle || !isIndexedDbAvailable()) return false;

  try {
    const db = await openDb();
    const tx = conversationWriteTransaction(db);
    const store = tx.objectStore(DB_STORES.CONVERSATIONS);
    const existing = await requestToPromise<Conversation | undefined>(store.get(conversationId));

    if (!existing) {
      await transactionComplete(tx);
      return false;
    }

    putConversation(tx, {
      ...existing,
      title: trimmedTitle,
      isTitleEdited: true,
    });
    await transactionComplete(tx);
    return true;
  } catch (error) {
    console.error('Error renaming conversation in IndexedDB:', error);
    return false;
  }
}

export async function updateConversationMessages(
  conversationId: string,
  messages: ChatMessage[]
): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;

  try {
    const db = await openDb();
    const tx = conversationWriteTransaction(db);
    const store = tx.objectStore(DB_STORES.CONVERSATIONS);
    const existing = await requestToPromise<Conversation | undefined>(store.get(conversationId));

    if (!existing) {
      await transactionComplete(tx);
      return false;
    }

    putConversation(tx, {
      ...existing,
      messages,
    });
    await transactionComplete(tx);
    return true;
  } catch (error) {
    console.error('Error updating conversation messages in IndexedDB:', error);
    return false;
  }
}

export async function deleteConversation(id: string): Promise<void> {
  if (!isIndexedDbAvailable()) return;

  try {
    const currentId = await getCurrentConversationId();
    const db = await openDb();
    const tx = conversationWriteTransaction(db);
    const store = tx.objectStore(DB_STORES.CONVERSATIONS);
    store.delete(id);
    if (tx.objectStoreNames.contains(DB_STORES.CONVERSATION_INDEX)) {
      tx.objectStore(DB_STORES.CONVERSATION_INDEX).delete(id);
    }
    await transactionComplete(tx);

    if (currentId === id) {
      await setCurrentConversationId(null);
    }
  } catch (error) {
    console.error('Error deleting conversation from IndexedDB:', error);
  }
}

export async function getConversation(id: string): Promise<Conversation | undefined> {
  if (!isIndexedDbAvailable()) return undefined;

  try {
    return await readConversation(id);
  } catch (error) {
    console.error('Error loading conversation from IndexedDB:', error);
    return undefined;
  }
}

// Rejects on failure, for callers that must not mistake an error for a deleted conversation.
export async function readConversation(id: string): Promise<Conversation | undefined> {
  const db = await openDb();
  const tx = db.transaction(DB_STORES.CONVERSATIONS, 'readonly');
  const done = transactionComplete(tx);
  const result = await requestToPromise<Conversation | undefined>(
    tx.objectStore(DB_STORES.CONVERSATIONS).get(id)
  );
  await done;
  return result;
}

// Conversation export folder. Directory handles can be stored in IndexedDB but not as JSON.
export async function getConversationExportConfig(): Promise<ConversationExportConfig | undefined> {
  const db = await openDb();
  const tx = db.transaction(DB_STORES.META, 'readonly');
  const done = transactionComplete(tx);
  const entry = await requestToPromise<{ key: string; value: ConversationExportConfig } | undefined>(
    tx.objectStore(DB_STORES.META).get(META_KEYS.CONVERSATION_EXPORT)
  );
  await done;
  return entry?.value;
}

export async function setConversationExportConfig(config: ConversationExportConfig): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(DB_STORES.META, 'readwrite');
  tx.objectStore(DB_STORES.META).put({ key: META_KEYS.CONVERSATION_EXPORT, value: config });
  await transactionComplete(tx);
}

// Current Conversation
export async function getCurrentConversationId(): Promise<string | null> {
  if (!isIndexedDbAvailable()) return null;

  try {
    const db = await openDb();
    const tx = db.transaction(DB_STORES.META, 'readonly');
    const store = tx.objectStore(DB_STORES.META);
    const entry = await requestToPromise<{ key: string; value: string } | undefined>(
      store.get(META_KEYS.CURRENT_CONVERSATION_ID)
    );
    await transactionComplete(tx);
    return entry?.value ?? null;
  } catch (error) {
    console.error('Error loading current conversation id from IndexedDB:', error);
    return null;
  }
}

export async function setCurrentConversationId(id: string | null): Promise<void> {
  if (!isIndexedDbAvailable()) return;

  try {
    const db = await openDb();
    const tx = db.transaction(DB_STORES.META, 'readwrite');
    const store = tx.objectStore(DB_STORES.META);

    if (id === null) {
      store.delete(META_KEYS.CURRENT_CONVERSATION_ID);
    } else {
      store.put({ key: META_KEYS.CURRENT_CONVERSATION_ID, value: id });
    }

    await transactionComplete(tx);
  } catch (error) {
    console.error('Error saving current conversation id to IndexedDB:', error);
  }
}

const DEFAULT_SYNC_PATH = 'llm-chat-settings.enc.json';

type StoredSettingsSyncConfig = Partial<SettingsSyncConfig> & { gistId?: unknown };

export function getSettingsSyncConfig(): SettingsSyncConfig {
  const stored = getFromStorage<StoredSettingsSyncConfig>(STORAGE_KEYS.SETTINGS_SYNC_CONFIG, {});
  // Legacy Gist configs used a broadly scoped token; do not reuse it for repo sync.
  const isLegacy = typeof stored.repository !== 'string';

  return {
    githubToken: !isLegacy && typeof stored.githubToken === 'string' ? stored.githubToken : '',
    repository: !isLegacy ? stored.repository ?? '' : '',
    path: typeof stored.path === 'string' && stored.path.trim()
      ? stored.path
      : DEFAULT_SYNC_PATH,
  };
}

// Returns the Gist ID left over from the old (insecure) Gist sync, if any.
export function getLegacyGistId(): string | null {
  const stored = getFromStorage<StoredSettingsSyncConfig>(STORAGE_KEYS.SETTINGS_SYNC_CONFIG, {});
  return typeof stored.gistId === 'string' && stored.gistId.trim() ? stored.gistId.trim() : null;
}

export function setSettingsSyncConfig(config: SettingsSyncConfig): boolean {
  return saveToStorage(STORAGE_KEYS.SETTINGS_SYNC_CONFIG, {
    githubToken: config.githubToken,
    repository: config.repository,
    path: config.path.trim() || DEFAULT_SYNC_PATH,
  });
}

// Utility function to generate unique IDs
export function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}
