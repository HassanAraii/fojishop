import type { LocalKhataSnapshot } from './localStore';
import { createEmptySnapshot, loadLocalSnapshot } from './localStore';
import type { SyncConflict, PendingSyncItem } from '../types/khata';

const DB_NAME = 'rooh_e_rawah_khata_db';
const DB_VERSION = 3;
const SNAPSHOTS_STORE = 'snapshots';
const CONFLICTS_STORE = 'conflicts';
const AUTH_META_STORE = 'auth_meta';
const PENDING_SYNC_STORE = 'pending_sync';

export interface StorageHealth {
  supported: boolean;
  persisted: boolean | null;
  usageBytes: number | null;
  quotaBytes: number | null;
}

function openKhataDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(db);
    };
    const timer = window.setTimeout(() => finish(null), 5000);
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SNAPSHOTS_STORE)) {
          db.createObjectStore(SNAPSHOTS_STORE);
        }
        if (!db.objectStoreNames.contains(CONFLICTS_STORE)) {
          db.createObjectStore(CONFLICTS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(AUTH_META_STORE)) {
          db.createObjectStore(AUTH_META_STORE);
        }
        if (!db.objectStoreNames.contains(PENDING_SYNC_STORE)) {
          db.createObjectStore(PENDING_SYNC_STORE, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // Close gracefully if another tab upgrades IndexedDB so we never block
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
        };
        if (settled) {
          try {
            db.close();
          } catch {
            // ignore
          }
          return;
        }
        finish(db);
      };
      request.onerror = () => finish(null);
      request.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

/**
 * Loads a snapshot from IndexedDB first. If IndexedDB is empty, safely migrates
 * any existing legacy localStorage snapshot without deleting the original copy.
 */
export async function idbLoadSnapshot(key: string): Promise<LocalKhataSnapshot> {
  const db = await openKhataDb();
  if (!db) {
    return loadLocalSnapshot(key);
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readonly');
      const store = tx.objectStore(SNAPSHOTS_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        db.close();
        if (req.result && typeof req.result === 'object') {
          const parsed = req.result as Partial<LocalKhataSnapshot>;
          resolve({
            shopName: typeof parsed.shopName === 'string' && parsed.shopName.trim() ? parsed.shopName : 'Rooh e Rawah',
            ownerPhone: typeof parsed.ownerPhone === 'string' ? parsed.ownerPhone : '',
            customers: Array.isArray(parsed.customers) ? parsed.customers : [],
            suppliers: Array.isArray(parsed.suppliers) ? parsed.suppliers : [],
            entries: Array.isArray(parsed.entries) ? parsed.entries : [],
            expenses: Array.isArray(parsed.expenses) ? parsed.expenses : [],
            trash: Array.isArray(parsed.trash) ? parsed.trash : [],
            savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
            hasUnsyncedLocalData: Boolean(parsed.hasUnsyncedLocalData),
          });
          return;
        }
        // Safe one-time read of legacy localStorage snapshot (never deletes legacy copy)
        const legacy = loadLocalSnapshot(key);
        const hasLegacy =
          legacy.customers.length > 0 ||
          legacy.suppliers.length > 0 ||
          legacy.entries.length > 0 ||
          legacy.expenses.length > 0 ||
          (legacy.trash?.length || 0) > 0;
        if (hasLegacy) {
          void idbSaveSnapshot(key, legacy);
          resolve(legacy);
        } else {
          resolve(createEmptySnapshot());
        }
      };
      req.onerror = () => {
        db.close();
        resolve(loadLocalSnapshot(key));
      };
    } catch {
      db.close();
      resolve(loadLocalSnapshot(key));
    }
  });
}

export async function idbSaveSnapshot(key: string, snapshot: LocalKhataSnapshot): Promise<boolean> {
  const payload: LocalKhataSnapshot = {
    ...snapshot,
    savedAt: snapshot.savedAt || new Date().toISOString(),
  };
  const db = await openKhataDb();
  if (!db) {
    return false;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite');
      const store = tx.objectStore(SNAPSHOTS_STORE);
      store.put(payload, key);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function idbLoadConflicts(ownerId?: string): Promise<SyncConflict[]> {
  if (!ownerId) return [];
  const db = await openKhataDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CONFLICTS_STORE, 'readonly');
      const req = tx.objectStore(CONFLICTS_STORE).getAll();
      req.onsuccess = () => {
        db.close();
        const all = Array.isArray(req.result) ? (req.result as SyncConflict[]) : [];
        // Strictly scope conflicts to the active authenticated account
        resolve(all.filter((c) => c.ownerId === ownerId));
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function idbSaveConflict(conflict: SyncConflict): Promise<void> {
  const db = await openKhataDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CONFLICTS_STORE, 'readwrite');
      tx.objectStore(CONFLICTS_STORE).put(conflict);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function idbDeleteConflict(id: string): Promise<void> {
  const db = await openKhataDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CONFLICTS_STORE, 'readwrite');
      tx.objectStore(CONFLICTS_STORE).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function idbGetAuthMeta<T>(key: string): Promise<T | null> {
  const db = await openKhataDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(AUTH_META_STORE, 'readonly');
      const req = tx.objectStore(AUTH_META_STORE).get(key);
      req.onsuccess = () => {
        db.close();
        resolve(req.result !== undefined ? (req.result as T) : null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
      tx.onabort = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function idbSetAuthMeta<T>(key: string, value: T): Promise<boolean> {
  const db = await openKhataDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(AUTH_META_STORE, 'readwrite');
      tx.objectStore(AUTH_META_STORE).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function idbDeleteAuthMeta(key: string): Promise<void> {
  const db = await openKhataDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(AUTH_META_STORE, 'readwrite');
      tx.objectStore(AUTH_META_STORE).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function idbListAuthMeta<T>(keyPrefix: string): Promise<T[]> {
  const db = await openKhataDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(AUTH_META_STORE, 'readonly');
      const store = tx.objectStore(AUTH_META_STORE);
      const out: T[] = [];
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (typeof cursor.key === 'string' && cursor.key.startsWith(keyPrefix)) {
            out.push(cursor.value as T);
          }
          cursor.continue();
        } else {
          db.close();
          resolve(out);
        }
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
      tx.onabort = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

/**
 * Requests browser persistent storage so IndexedDB & offline cache are less
 * likely to be evicted during multi-week offline periods.
 */
export async function requestPersistentStorage(): Promise<StorageHealth> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return { supported: false, persisted: null, usageBytes: null, quotaBytes: null };
  }
  try {
    let persisted = typeof navigator.storage.persisted === 'function'
      ? await navigator.storage.persisted()
      : null;
    if (persisted === false && typeof navigator.storage.persist === 'function') {
      persisted = await navigator.storage.persist();
    }
    let usageBytes: number | null = null;
    let quotaBytes: number | null = null;
    if (typeof navigator.storage.estimate === 'function') {
      const estimate = await navigator.storage.estimate();
      usageBytes = typeof estimate.usage === 'number' ? estimate.usage : null;
      quotaBytes = typeof estimate.quota === 'number' ? estimate.quota : null;
    }
    return { supported: true, persisted, usageBytes, quotaBytes };
  } catch {
    return { supported: false, persisted: null, usageBytes: null, quotaBytes: null };
  }
}

export async function idbLoadPendingQueue(ownerId: string): Promise<PendingSyncItem[]> {
  if (!ownerId) return [];
  const db = await openKhataDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PENDING_SYNC_STORE, 'readonly');
      const req = tx.objectStore(PENDING_SYNC_STORE).getAll();
      req.onsuccess = () => {
        db.close();
        const all = Array.isArray(req.result) ? (req.result as PendingSyncItem[]) : [];
        resolve(all.filter((item) => item && item.ownerId === ownerId));
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function idbPutPendingItem(item: PendingSyncItem): Promise<boolean> {
  const db = await openKhataDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PENDING_SYNC_STORE, 'readwrite');
      tx.objectStore(PENDING_SYNC_STORE).put(item);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function idbDeletePendingItem(id: string): Promise<boolean> {
  const db = await openKhataDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PENDING_SYNC_STORE, 'readwrite');
      tx.objectStore(PENDING_SYNC_STORE).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function idbDeletePendingItemsBatch(ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const db = await openKhataDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PENDING_SYNC_STORE, 'readwrite');
      const store = tx.objectStore(PENDING_SYNC_STORE);
      for (const id of ids) store.delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}
