import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  waitForPendingWrites,
  where,
  writeBatch,
  type DocumentData,
  type QueryConstraint,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  testConnection,
} from '../lib/firebase';
import {
  idbDeleteConflict,
  idbGetAuthMeta,
  idbLoadConflicts,
  idbLoadSnapshot,
  idbSaveConflict,
  idbSaveSnapshot,
  idbSetAuthMeta,
  requestPersistentStorage,
  type StorageHealth,
} from '../lib/indexedDbStore';
import { isMissingIndexError } from '../lib/firestoreQueries';
import {
  createDemoDataset,
  getOfflineGuestKey,
  getUserMirrorKey,
} from '../lib/localStore';
import {
  canUseOfflineSession,
  classifyAuthError,
  clearLastActiveOfflineUid,
  createOfflinePasswordRecord,
  createOrUpdateOnlineOfflineProfile,
  createPinVerifier,
  getLastActiveOfflineUid,
  loadOfflinePasswordRecord,
  loadOfflineProfile,
  LOCAL_OFFLINE_WORKSPACE_UID,
  PIN_PBKDF2_ITERATIONS,
  saveOfflinePasswordRecord,
  saveOfflineProfile,
  setLastActiveOfflineUid,
  verifyOfflinePasswordWithLockout,
  verifyPinWithLockout,
  type AuthorizedOfflineProfile,
  type LocalOfflinePasswordRecord,
} from '../lib/offlineAuth';
import type {
  BackupImportReport,
  Customer,
  Expense,
  KhataBackup,
  LedgerEntry,
  PartyType,
  Supplier,
  SyncConflict,
  SyncState,
  TrashItem,
} from '../types/khata';
import {
  calculateItemsTotal,
  calculatePartyBalance,
  chunkArray,
  dedupeEntries,
  formatDisplayDate,
  formatPKR,
  generateSafeId,
  hasConcurrentConflict,
  LIMITS,
  mergeUniqueById,
  roundCurrency2,
  sanitizeItems,
  todayIsoDate,
} from '../utils/khata';
import { compareEntriesDesc } from '../utils/ledgerQueries';
import { useOnlineStatus } from './useOnlineStatus';

const PAGE_SIZE = 500;
const DELTA_OVERLAP_MS = 5000;
const LIVE_DELTA_LIMIT = 200;
const BATCH_CHUNK_SIZE = 400;

interface SyncCursorMeta {
  customersSyncMs: number;
  suppliersSyncMs: number;
  entriesSyncMs: number;
  trashSyncMs: number;
}

function getSyncCursorKey(uid: string): string {
  return `sync_cursor_v1_${uid}`;
}

function extractTimestampMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'object' && typeof (val as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (val as { toMillis: () => number }).toMillis();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'object' && typeof (val as { seconds?: unknown }).seconds === 'number') {
    return (val as { seconds: number }).seconds * 1000;
  }
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toPlainCustomer(id: string, data: Record<string, unknown>, ownerId: string): Customer {
  return {
    id,
    ownerId,
    name: String(data.name || ''),
    phone: String(data.phone || ''),
    cnic: String(data.cnic || ''),
    address: String(data.address || ''),
    notes: String(data.notes || ''),
    isInactive: Boolean(data.isInactive),
    ...(typeof data.openingBalance === 'number' && Number.isFinite(data.openingBalance)
      ? { openingBalance: data.openingBalance }
      : {}),
    version: typeof data.version === 'number' && Number.isInteger(data.version) && data.version >= 1 ? data.version : 1,
    clientUpdatedAt:
      typeof data.clientUpdatedAt === 'number' && Number.isFinite(data.clientUpdatedAt)
        ? data.clientUpdatedAt
        : 0,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function toPlainSupplier(id: string, data: Record<string, unknown>, ownerId: string): Supplier {
  return {
    id,
    ownerId,
    name: String(data.name || ''),
    phone: String(data.phone || ''),
    company: String(data.company || ''),
    notes: String(data.notes || ''),
    isInactive: Boolean(data.isInactive),
    ...(typeof data.openingBalance === 'number' && Number.isFinite(data.openingBalance)
      ? { openingBalance: data.openingBalance }
      : {}),
    version: typeof data.version === 'number' && Number.isInteger(data.version) && data.version >= 1 ? data.version : 1,
    clientUpdatedAt:
      typeof data.clientUpdatedAt === 'number' && Number.isFinite(data.clientUpdatedAt)
        ? data.clientUpdatedAt
        : 0,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function toPlainEntry(id: string, data: Record<string, unknown>, ownerId: string): LedgerEntry {
  const partyType = data.partyType === 'supplier' ? 'supplier' : 'customer';
  const entryType =
    data.entryType === 'payment'
      ? 'payment'
      : partyType === 'supplier'
        ? 'purchase'
        : 'udhaar';
  return {
    id,
    ownerId,
    partyType,
    partyId: String(data.partyId || ''),
    entryType,
    amount: Number(data.amount) || 0,
    items: Array.isArray(data.items) ? sanitizeItems(data.items as LedgerEntry['items']) : [],
    note: String(data.note || ''),
    entryDate: String(data.entryDate || todayIsoDate()),
    version: typeof data.version === 'number' && Number.isInteger(data.version) && data.version >= 1 ? data.version : 1,
    clientUpdatedAt:
      typeof data.clientUpdatedAt === 'number' && Number.isFinite(data.clientUpdatedAt)
        ? data.clientUpdatedAt
        : 0,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function toPlainExpense(id: string, data: Record<string, unknown>, ownerId: string): Expense {
  return {
    id,
    ownerId,
    title: String(data.title || ''),
    category: (data.category as Expense['category']) || 'Other',
    amount: Number(data.amount) || 0,
    note: String(data.note || ''),
    expenseDate: String(data.expenseDate || todayIsoDate()),
    version: typeof data.version === 'number' && Number.isInteger(data.version) && data.version >= 1 ? data.version : 1,
    clientUpdatedAt:
      typeof data.clientUpdatedAt === 'number' && Number.isFinite(data.clientUpdatedAt)
        ? data.clientUpdatedAt
        : 0,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function toPlainTrashItem(id: string, data: Record<string, unknown>, ownerId: string): TrashItem {
  const rawType = data.itemType;
  const itemType: TrashItem['itemType'] =
    rawType === 'supplier' || rawType === 'entry' || rawType === 'expense' ? rawType : 'customer';
  return {
    id,
    ownerId,
    itemType,
    itemId: String(data.itemId || id),
    title: String(data.title || 'Deleted item'),
    subtitle: String(data.subtitle || ''),
    amount: Number(data.amount) || 0,
    entryCount: Number(data.entryCount) || 0,
    deletedDate: String(data.deletedDate || todayIsoDate()),
    payloadJson: String(data.payloadJson || '{}'),
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function sortByDateDesc<T extends { id: string; entryDate?: string; expenseDate?: string; deletedDate?: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const da = a.entryDate ?? a.expenseDate ?? a.deletedDate ?? '';
    const dbDate = b.entryDate ?? b.expenseDate ?? b.deletedDate ?? '';
    const cmp = dbDate.localeCompare(da);
    if (cmp !== 0) return cmp;
    return (b.id || '').localeCompare(a.id || '');
  });
}

function sortByNameAsc<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.name.localeCompare(b.name));
}

function buildSafeTrashPayload(payload: unknown): string {
  const json = JSON.stringify(payload);
  if (json.length <= 490000) return json;
  return JSON.stringify({ truncated: true, note: 'Original record exceeded snapshot limit.' });
}

function stripUndefinedForCloud<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function safeNextVersion(prev?: number): number {
  const base = typeof prev === 'number' && Number.isInteger(prev) && prev >= 1 ? prev : 1;
  return Math.min(100000000, base + 1);
}

/**
 * Fetches an entire collection ONCE via sequential getDocs cursor pages (zero 500-record cap,
 * zero hanging real-time listeners across 100+ pages).
 */
async function fetchAllDocsByCursor<T extends { id: string; updatedAt?: unknown }>(params: {
  path: string;
  uid: string;
  mapDoc: (id: string, data: DocumentData, uid: string) => T;
  isCancelled: () => boolean;
}): Promise<{ items: T[]; maxUpdatedMs: number; readsUsed: number }> {
  const { path, uid, mapDoc, isCancelled } = params;
  const merged = new Map<string, T>();
  let afterDocId: string | null = null;
  let maxUpdatedMs = 0;
  let readsUsed = 0;

  while (!isCancelled()) {
    const constraints: QueryConstraint[] = [
      where('ownerId', '==', uid),
      orderBy(documentId()),
    ];
    if (afterDocId) {
      constraints.push(startAfter(afterDocId));
    }
    constraints.push(limit(PAGE_SIZE));

    const snap = await getDocs(query(collection(db, path), ...constraints));
    readsUsed += Math.max(1, snap.size);
    for (const d of snap.docs) {
      const data = d.data();
      const mapped = mapDoc(d.id, data, uid);
      merged.set(mapped.id, mapped);
      const ms = extractTimestampMs(data.updatedAt);
      if (ms > maxUpdatedMs) maxUpdatedMs = ms;
    }

    if (snap.docs.length < PAGE_SIZE) break;
    afterDocId = snap.docs[snap.docs.length - 1].id;
  }

  return { items: Array.from(merged.values()), maxUpdatedMs, readsUsed };
}

/**
 * Fetches only records created or updated since lastSyncMs (with a small overlap window
 * to catch in-flight server timestamps). On 50,000+ records this typically costs 0–10 reads
 * instead of re-downloading the entire database.
 */
async function fetchDeltaDocsSince<T extends { id: string; updatedAt?: unknown }>(params: {
  path: string;
  uid: string;
  sinceMs: number;
  mapDoc: (id: string, data: DocumentData, uid: string) => T;
}): Promise<{ items: T[]; maxUpdatedMs: number; readsUsed: number }> {
  const { path, uid, sinceMs, mapDoc } = params;
  const safeSince = Timestamp.fromMillis(Math.max(0, sinceMs - DELTA_OVERLAP_MS));
  const merged = new Map<string, T>();
  let lastSnapDoc: DocumentData | null = null;
  let maxUpdatedMs = sinceMs;
  let readsUsed = 0;

  while (true) {
    const constraints: QueryConstraint[] = [
      where('ownerId', '==', uid),
      where('updatedAt', '>', safeSince),
      orderBy('updatedAt', 'asc'),
      orderBy(documentId(), 'asc'),
    ];
    if (lastSnapDoc) {
      constraints.push(startAfter(lastSnapDoc));
    }
    constraints.push(limit(PAGE_SIZE));
    const snap = await getDocs(query(collection(db, path), ...constraints));
    readsUsed += Math.max(1, snap.size);
    for (const d of snap.docs) {
      const data = d.data();
      const mapped = mapDoc(d.id, data, uid);
      merged.set(mapped.id, mapped);
      const ms = extractTimestampMs(data.updatedAt);
      if (ms > maxUpdatedMs) maxUpdatedMs = ms;
    }
    if (snap.docs.length < PAGE_SIZE) break;
    lastSnapDoc = snap.docs[snap.docs.length - 1];
  }

  return { items: Array.from(merged.values()), maxUpdatedMs, readsUsed };
}

/**
 * Single bounded live listener capturing only documents changed at or after liveStartMs.
 * Keeps multi-device sync real-time without attaching 100 listeners across old history.
 */
function subscribeLiveDelta<T extends { id: string; updatedAt?: unknown }>(params: {
  path: string;
  uid: string;
  sinceMs: number;
  mapDoc: (id: string, data: DocumentData, uid: string) => T;
  onDelta: (items: T[], maxUpdatedMs: number) => void;
  onMeta: (meta: { hasPendingWrites: boolean; fromCache: boolean }) => void;
  onError: (err: unknown) => void;
}): Unsubscribe {
  const { path, uid, sinceMs, mapDoc, onDelta, onMeta, onError } = params;
  const safeSince = Timestamp.fromMillis(Math.max(0, sinceMs - DELTA_OVERLAP_MS));
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    where('updatedAt', '>=', safeSince),
    orderBy('updatedAt', 'asc'),
    limit(LIVE_DELTA_LIMIT)
  );
  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snap) => {
      onMeta({
        hasPendingWrites: snap.metadata.hasPendingWrites,
        fromCache: snap.metadata.fromCache,
      });
      if (snap.empty) return;
      const items: T[] = [];
      let maxUpdatedMs = sinceMs;
      for (const change of snap.docChanges()) {
        if (change.type === 'removed') continue;
        const data = change.doc.data();
        items.push(mapDoc(change.doc.id, data, uid));
        const ms = extractTimestampMs(data.updatedAt);
        if (ms > maxUpdatedMs) maxUpdatedMs = ms;
      }
      if (items.length > 0) {
        onDelta(items, maxUpdatedMs);
      }
    },
    (err) => {
      onError(err);
    }
  );
}

function summarizeRecord(type: SyncConflict['recordType'], payload: Record<string, unknown>): string {
  if (type === 'customer' || type === 'supplier') {
    const parts = [
      String(payload.name || ''),
      payload.phone ? String(payload.phone) : '',
      payload.isInactive ? 'Inactive' : 'Active',
    ].filter(Boolean);
    return parts.join(' · ') || 'Account details';
  }
  if (type === 'entry') {
    return `${String(payload.entryType || '')} · ${formatPKR(Number(payload.amount) || 0)} · ${formatDisplayDate(String(payload.entryDate || ''))}`;
  }
  return `${String(payload.title || '')} · ${formatPKR(Number(payload.amount) || 0)} · ${formatDisplayDate(String(payload.expenseDate || ''))}`;
}

export function useKhataStore() {
  const isOnline = useOnlineStatus();
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [offlineProfile, setOfflineProfile] = useState<AuthorizedOfflineProfile | null>(null);
  const [offlineSessionActive, setOfflineSessionActive] = useState(false);
  const [offlinePasswordRecord, setOfflinePasswordRecord] =
    useState<LocalOfflinePasswordRecord | null>(null);
  const [localOfflineUnlocked, setLocalOfflineUnlocked] = useState(false);
  const [pinUnlockedUid, setPinUnlockedUid] = useState<string | null>(null);
  const [reauthRequired, setReauthRequired] = useState(false);
  const [signedOutOfflineNotice, setSignedOutOfflineNotice] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'info' | 'error' } | null>(null);

  const [shopName, setShopName] = useState('Rooh e Rawah');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [storageHealth, setStorageHealth] = useState<StorageHealth | null>(null);
  const [dataReady, setDataReady] = useState(false);

  const [pendingFlags, setPendingFlags] = useState({
    profile: false,
    customers: false,
    suppliers: false,
    entries: false,
    expenses: false,
    trash: false,
  });
  const [cacheFlags, setCacheFlags] = useState({
    customers: false,
    suppliers: false,
    entries: false,
    expenses: false,
    trash: false,
  });
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingLocalCount, setPendingLocalCount] = useState(0);
  const [syncEpoch, setSyncEpoch] = useState(0);
  const [lastSyncMode, setLastSyncMode] = useState<'delta' | 'full' | 'cache' | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const profileExistsRef = useRef(false);
  const prevActiveUidRef = useRef<string | null>(null);
  const skipMirrorSaveForUidRef = useRef<string | null>(null);
  const explicitSignOutRef = useRef(false);
  const forceFullSyncRef = useRef(false);
  const mirrorSaveTimerRef = useRef<number | null>(null);

  const getSnapshotKeyForUid = useCallback((uid: string) => {
    return uid === LOCAL_OFFLINE_WORKSPACE_UID ? getOfflineGuestKey() : getUserMirrorKey(uid);
  }, []);

  const isLocalPasswordOffline = Boolean(!user && localOfflineUnlocked);
  const activeUid =
    user?.uid ??
    (localOfflineUnlocked
      ? LOCAL_OFFLINE_WORKSPACE_UID
      : offlineSessionActive && canUseOfflineSession(offlineProfile)
        ? offlineProfile.uid
        : null);
  const activeEmail =
    user?.email ??
    (localOfflineUnlocked
      ? 'Offline local (password protected)'
      : offlineSessionActive && canUseOfflineSession(offlineProfile)
        ? offlineProfile.email
        : null);
  const activeOfflineAuthorized = canUseOfflineSession(offlineProfile) ? offlineProfile : null;

  // Require PIN lock ONLY for authorized Google offline sessions with PIN enabled (not standalone password mode)
  const pinLocked = Boolean(
    activeUid &&
      activeUid !== LOCAL_OFFLINE_WORKSPACE_UID &&
      !isOnline &&
      offlineProfile &&
      offlineProfile.uid === activeUid &&
      offlineProfile.pinEnabled &&
      pinUnlockedUid !== activeUid
  );

  const notify = useCallback((message: string, tone: 'success' | 'info' | 'error' = 'success') => {
    setToast({ message, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const resetInMemoryState = useCallback(() => {
    setShopName('Rooh e Rawah');
    setOwnerPhone('');
    setCustomers([]);
    setSuppliers([]);
    setEntries([]);
    setExpenses([]);
    setTrash([]);
    setConflicts([]);
    setDataReady(false);
    setLastSyncedAt(null);
    setSyncError(null);
    setPendingLocalCount(0);
    setPendingFlags({
      profile: false,
      customers: false,
      suppliers: false,
      entries: false,
      expenses: false,
      trash: false,
    });
    setCacheFlags({
      customers: false,
      suppliers: false,
      entries: false,
      expenses: false,
      trash: false,
    });
    profileExistsRef.current = false;
  }, []);

  // Startup connection check (no-op) + persistent storage request + load offline password state
  useEffect(() => {
    void testConnection();
    void requestPersistentStorage().then((health) => setStorageHealth(health));
    void loadOfflinePasswordRecord().then((rec) => setOfflinePasswordRecord(rec));
  }, []);

  // Track Firebase Auth state & enforce verified email + authorized offline profile rules
  useEffect(() => {
    let active = true;
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      void (async () => {
        if (!active) return;

        if (currentUser) {
          // Enforce verified Google email on the client side to match firestore.rules
          if (!currentUser.emailVerified) {
            await signOut(auth).catch(() => {});
            if (!active) return;
            setUser(null);
            setOfflineSessionActive(false);
            setReauthRequired(false);
            setAuthError(
              'Your Google email address is not verified. Verify your email with Google before signing in.'
            );
            setAuthReady(true);
            return;
          }

          explicitSignOutRef.current = false;
          setSignedOutOfflineNotice(false);
          setAuthError(null);
          setReauthRequired(false);

          const existingMeta = await loadOfflineProfile(currentUser.uid);
          const updatedMeta = createOrUpdateOnlineOfflineProfile(existingMeta, {
            uid: currentUser.uid,
            email: currentUser.email || '',
            displayName: currentUser.displayName || currentUser.email || 'Shop Owner',
            emailVerified: true,
          });
          await saveOfflineProfile(updatedMeta);
          await setLastActiveOfflineUid(currentUser.uid);

          if (!active) return;
          setOfflineProfile(updatedMeta);
          setUser(currentUser);
          setOfflineSessionActive(false);
          setAuthReady(true);
          return;
        }

        // No live Firebase user — check if a previously authenticated & non-logged-out account exists on this device
        setUser(null);
        const lastUid = await getLastActiveOfflineUid();
        const storedProfile = lastUid ? await loadOfflineProfile(lastUid) : null;
        if (!active) return;

        if (canUseOfflineSession(storedProfile) && !explicitSignOutRef.current) {
          setOfflineProfile(storedProfile);
          if (!navigator.onLine) {
            setOfflineSessionActive(true);
          } else {
            setOfflineSessionActive(false);
          }
          setSignedOutOfflineNotice(false);
        } else {
          setOfflineProfile(storedProfile);
          setOfflineSessionActive(false);
          setSignedOutOfflineNotice(Boolean(storedProfile && storedProfile.loggedOutAt));
        }
        setAuthReady(true);
      })();
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  // Strictly isolate in-memory state and queued conflicts whenever the active account changes
  useEffect(() => {
    const prevUid = prevActiveUidRef.current;
    if (prevUid !== activeUid) {
      resetInMemoryState();
      prevActiveUidRef.current = activeUid;
    }
    if (!activeUid) {
      setConflicts([]);
      return;
    }
    let cancelled = false;
    void idbLoadConflicts(activeUid).then((list) => {
      if (!cancelled) setConflicts(list);
    });
    return () => {
      cancelled = true;
    };
  }, [activeUid, resetInMemoryState]);

  // Keep count of pending offline changes for the ACTIVE workspace only
  const refreshAccountPendingCount = useCallback(async (uid: string | null) => {
    if (!uid) {
      setPendingLocalCount(0);
      return 0;
    }
    const snap = await idbLoadSnapshot(getSnapshotKeyForUid(uid));
    if (!snap.hasUnsyncedLocalData) {
      setPendingLocalCount(0);
      return 0;
    }
    const count =
      snap.customers.length + snap.suppliers.length + snap.entries.length + snap.expenses.length;
    setPendingLocalCount(count);
    return count;
  }, [getSnapshotKeyForUid]);

  // Load offline snapshot from IndexedDB when in password-protected local mode OR authorized offline Google session
  useEffect(() => {
    if (!authReady || user || (!offlineSessionActive && !localOfflineUnlocked) || !activeUid) return;
    const uid = activeUid;
    let cancelled = false;
    void idbLoadSnapshot(getSnapshotKeyForUid(uid)).then((snap) => {
      if (cancelled) return;
      setShopName(snap.shopName);
      setOwnerPhone(snap.ownerPhone);
      setCustomers(sortByNameAsc(snap.customers));
      setSuppliers(sortByNameAsc(snap.suppliers));
      setEntries(sortByDateDesc(dedupeEntries(snap.entries)));
      setExpenses(sortByDateDesc(snap.expenses));
      setTrash(sortByDateDesc(snap.trash || []));
      setDataReady(true);
      setLastSyncedAt(snap.savedAt);
      void refreshAccountPendingCount(uid);
    });
    return () => {
      cancelled = true;
    };
  }, [authReady, user, offlineSessionActive, localOfflineUnlocked, activeUid, getSnapshotKeyForUid, refreshAccountPendingCount]);

  // Persist offline mode changes into that SPECIFIC workspace's IndexedDB mirror
  const saveOfflineAccountState = useCallback(
    (next: {
      shopName?: string;
      ownerPhone?: string;
      customers?: Customer[];
      suppliers?: Supplier[];
      entries?: LedgerEntry[];
      expenses?: Expense[];
      trash?: TrashItem[];
      hasUnsyncedLocalData?: boolean;
    }) => {
      if (!activeUid) return;
      const merged = {
        shopName: next.shopName ?? shopName,
        ownerPhone: next.ownerPhone ?? ownerPhone,
        customers: next.customers ?? customers,
        suppliers: next.suppliers ?? suppliers,
        entries: next.entries ?? entries,
        expenses: next.expenses ?? expenses,
        trash: next.trash ?? trash,
        savedAt: new Date().toISOString(),
        hasUnsyncedLocalData: next.hasUnsyncedLocalData ?? true,
      };
      void idbSaveSnapshot(getSnapshotKeyForUid(activeUid), merged).then(() => {
        void refreshAccountPendingCount(activeUid);
      });
      setLastSyncedAt(merged.savedAt);
    },
    [activeUid, shopName, ownerPhone, customers, suppliers, entries, expenses, trash, getSnapshotKeyForUid, refreshAccountPendingCount]
  );

  // Cloud mode: mirror dataset into this account's IndexedDB mirror (debounced to avoid thrashing
  // IndexedDB when 50,000+ entries are loaded) without clobbering unsynced offline edits.
  useEffect(() => {
    if (!user || !dataReady) return;
    if (skipMirrorSaveForUidRef.current === user.uid) return;
    const uid = user.uid;
    const anyPending =
      pendingFlags.profile ||
      pendingFlags.customers ||
      pendingFlags.suppliers ||
      pendingFlags.entries ||
      pendingFlags.expenses ||
      pendingFlags.trash;

    if (mirrorSaveTimerRef.current) {
      window.clearTimeout(mirrorSaveTimerRef.current);
    }

    const flushSnapshot = () => {
      if (skipMirrorSaveForUidRef.current === uid) return;
      void idbSaveSnapshot(getUserMirrorKey(uid), {
        shopName,
        ownerPhone,
        customers,
        suppliers,
        entries,
        expenses,
        trash,
        savedAt: new Date().toISOString(),
        hasUnsyncedLocalData: anyPending,
      });
    };

    mirrorSaveTimerRef.current = window.setTimeout(flushSnapshot, 1500);
    const onPageHide = () => flushSnapshot();
    window.addEventListener('pagehide', onPageHide);

    return () => {
      window.removeEventListener('pagehide', onPageHide);
      if (mirrorSaveTimerRef.current) {
        window.clearTimeout(mirrorSaveTimerRef.current);
        mirrorSaveTimerRef.current = null;
      }
    };
  }, [
    user,
    dataReady,
    shopName,
    ownerPhone,
    customers,
    suppliers,
    entries,
    expenses,
    trash,
    pendingFlags,
  ]);

  // Cloud mode: hydrate from durable IndexedDB mirror first, then run incremental updatedAt
  // delta sync (falling back to one-time sequential getDocs cursor scan on brand-new devices
  // or explicit Full Re-sync), plus ONE bounded live delta listener per collection.
  useEffect(() => {
    if (!authReady || !user) return;
    const uid = user.uid;
    let cancelled = false;
    const unsubs: Unsubscribe[] = [];

    const handleListenerAuthError = (error: unknown, operation: OperationType, path: string) => {
      const classified = classifyAuthError(error);
      if (classified.requiresReauth) {
        setReauthRequired(true);
        setSyncError(classified.message);
        return;
      }
      handleFirestoreError(error, operation, path);
    };

    const applyTrashDeletions = (incomingTrash: TrashItem[]) => {
      const trashedCustomerIds = new Set<string>();
      const trashedSupplierIds = new Set<string>();
      const trashedEntryIds = new Set<string>();
      for (const t of incomingTrash) {
        if (t.itemType === 'customer' && t.itemId) trashedCustomerIds.add(t.itemId);
        else if (t.itemType === 'supplier' && t.itemId) trashedSupplierIds.add(t.itemId);
        else if (t.itemType === 'entry' && t.itemId) trashedEntryIds.add(t.itemId);
      }
      if (trashedCustomerIds.size > 0) {
        setCustomers((prev) => prev.filter((c) => !trashedCustomerIds.has(c.id)));
        setEntries((prev) =>
          prev.filter((e) => !(e.partyType === 'customer' && trashedCustomerIds.has(e.partyId)))
        );
      }
      if (trashedSupplierIds.size > 0) {
        setSuppliers((prev) => prev.filter((s) => !trashedSupplierIds.has(s.id)));
        setEntries((prev) =>
          prev.filter((e) => !(e.partyType === 'supplier' && trashedSupplierIds.has(e.partyId)))
        );
      }
      if (trashedEntryIds.size > 0) {
        setEntries((prev) => prev.filter((e) => !trashedEntryIds.has(e.id)));
      }
    };

    const profileRef = doc(db, 'users', uid);
    unsubs.push(
      onSnapshot(
        profileRef,
        { includeMetadataChanges: true },
        (snap) => {
          setPendingFlags((prev) => ({ ...prev, profile: snap.metadata.hasPendingWrites }));
          profileExistsRef.current = snap.exists();
          if (snap.exists()) {
            const data = snap.data();
            setShopName(String(data.shopName || 'Rooh e Rawah'));
            setOwnerPhone(String(data.ownerPhone || ''));
          }
          if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) {
            setLastSyncedAt(new Date().toISOString());
          }
        },
        (error) => {
          setSyncError('Could not sync shop profile.');
          handleListenerAuthError(error, OperationType.GET, `users/${uid}`);
        }
      )
    );

    const runSync = async () => {
      setSyncError(null);
      const isForceFull = forceFullSyncRef.current;
      forceFullSyncRef.current = false;

      // 1. Hydrate immediately from IndexedDB (0 Firestore reads)
      const [mirror, storedCursor] = await Promise.all([
        idbLoadSnapshot(getUserMirrorKey(uid)),
        idbGetAuthMeta<SyncCursorMeta>(getSyncCursorKey(uid)),
      ]);
      if (cancelled) return;

      if (mirror.hasUnsyncedLocalData) {
        skipMirrorSaveForUidRef.current = uid;
      }

      const hasLocalMirrorData =
        mirror.customers.length > 0 ||
        mirror.suppliers.length > 0 ||
        mirror.entries.length > 0 ||
        mirror.expenses.length > 0 ||
        (mirror.trash?.length || 0) > 0;

      if (hasLocalMirrorData) {
        setShopName(mirror.shopName);
        setOwnerPhone(mirror.ownerPhone);
        setCustomers(sortByNameAsc(mirror.customers));
        setSuppliers(sortByNameAsc(mirror.suppliers));
        setEntries([...dedupeEntries(mirror.entries)].sort(compareEntriesDesc));
        setExpenses(sortByDateDesc(mirror.expenses));
        setTrash(sortByDateDesc(mirror.trash || []));
        setLastSyncedAt(mirror.savedAt);
        setLastSyncMode('cache');
        setDataReady(true);
      }
      void refreshAccountPendingCount(uid);

      if (!navigator.onLine) {
        setDataReady(true);
        return;
      }

      // 2. Decide incremental delta vs initial one-time cursor fetch
      const canUseDelta =
        !isForceFull &&
        hasLocalMirrorData &&
        storedCursor &&
        storedCursor.customersSyncMs > 0 &&
        storedCursor.suppliersSyncMs > 0 &&
        storedCursor.entriesSyncMs > 0;

      const syncStartMs = Date.now();
      const nextCursor: SyncCursorMeta = {
        customersSyncMs: storedCursor?.customersSyncMs || 0,
        suppliersSyncMs: storedCursor?.suppliersSyncMs || 0,
        entriesSyncMs: storedCursor?.entriesSyncMs || 0,
        trashSyncMs: storedCursor?.trashSyncMs || 0,
      };
      let usedFullFallback = false;
      let missingIndexWarned = false;

      setIsSyncing(true);
      try {
        const custPath = `users/${uid}/customers`;
        const suppPath = `users/${uid}/suppliers`;
        const entPath = `users/${uid}/entries`;
        const trashPath = `users/${uid}/trash`;

        const syncOne = async <T extends { id: string; updatedAt?: unknown }>(
          path: string,
          sinceMs: number,
          mapDoc: (id: string, data: DocumentData, uid: string) => T
        ): Promise<{ items: T[]; maxUpdatedMs: number; wasFull: boolean }> => {
          if (canUseDelta && sinceMs > 0) {
            try {
              const delta = await fetchDeltaDocsSince({ path, uid, sinceMs, mapDoc });
              return { items: delta.items, maxUpdatedMs: delta.maxUpdatedMs, wasFull: false };
            } catch (err) {
              if (isMissingIndexError(err)) {
                missingIndexWarned = true;
                // Safe fallback so the app keeps working until the owner creates the index
              } else {
                throw err;
              }
            }
          }
          const full = await fetchAllDocsByCursor({
            path,
            uid,
            mapDoc,
            isCancelled: () => cancelled,
          });
          usedFullFallback = true;
          return {
            items: full.items,
            maxUpdatedMs: full.maxUpdatedMs || syncStartMs,
            wasFull: true,
          };
        };

        const [custRes, suppRes, entRes, trashRes] = await Promise.all([
          syncOne(custPath, nextCursor.customersSyncMs, toPlainCustomer),
          syncOne(suppPath, nextCursor.suppliersSyncMs, toPlainSupplier),
          syncOne(entPath, nextCursor.entriesSyncMs, toPlainEntry),
          syncOne(trashPath, nextCursor.trashSyncMs, toPlainTrashItem),
        ]);
        if (cancelled) return;

        setCustomers((prev) =>
          custRes.wasFull
            ? sortByNameAsc(custRes.items)
            : custRes.items.length > 0
              ? sortByNameAsc(mergeUniqueById(prev, custRes.items))
              : prev
        );
        setSuppliers((prev) =>
          suppRes.wasFull
            ? sortByNameAsc(suppRes.items)
            : suppRes.items.length > 0
              ? sortByNameAsc(mergeUniqueById(prev, suppRes.items))
              : prev
        );
        setEntries((prev) =>
          entRes.wasFull
            ? dedupeEntries(entRes.items).sort(compareEntriesDesc)
            : entRes.items.length > 0
              ? dedupeEntries(mergeUniqueById(prev, entRes.items)).sort(compareEntriesDesc)
              : prev
        );
        setTrash((prev) =>
          trashRes.wasFull
            ? sortByDateDesc(trashRes.items)
            : trashRes.items.length > 0
              ? sortByDateDesc(mergeUniqueById(prev, trashRes.items))
              : prev
        );

        // If delta trash items arrived from another device, remove those IDs locally too
        if (!trashRes.wasFull && trashRes.items.length > 0) {
          applyTrashDeletions(trashRes.items);
        }

        nextCursor.customersSyncMs = Math.max(custRes.maxUpdatedMs, syncStartMs);
        nextCursor.suppliersSyncMs = Math.max(suppRes.maxUpdatedMs, syncStartMs);
        nextCursor.entriesSyncMs = Math.max(entRes.maxUpdatedMs, syncStartMs);
        nextCursor.trashSyncMs = Math.max(trashRes.maxUpdatedMs, syncStartMs);

        await idbSetAuthMeta(getSyncCursorKey(uid), nextCursor);
        if (cancelled) return;

        setLastSyncMode(usedFullFallback ? 'full' : 'delta');
        setCacheFlags({
          customers: false,
          suppliers: false,
          entries: false,
          expenses: false,
          trash: false,
        });
        setLastSyncedAt(new Date().toISOString());
        setDataReady(true);

        if (missingIndexWarned) {
          setSyncError(
            'Delta sync index missing — ran full cursor sync instead. Deploy firestore.indexes.json to cut daily reads.'
          );
        }

        // 3. Attach ONE tiny live delta listener per collection for real-time updates while open
        const attachLive = <T extends { id: string; updatedAt?: unknown }>(
          path: string,
          key: 'customers' | 'suppliers' | 'entries' | 'trash',
          mapDoc: (id: string, data: DocumentData, uid: string) => T,
          onItems: (items: T[]) => void,
          cursorField: keyof SyncCursorMeta
        ) => {
          unsubs.push(
            subscribeLiveDelta({
              path,
              uid,
              sinceMs: syncStartMs,
              mapDoc,
              onDelta: (items, maxMs) => {
                if (cancelled) return;
                onItems(items);
                nextCursor[cursorField] = Math.max(nextCursor[cursorField], maxMs);
                void idbSetAuthMeta(getSyncCursorKey(uid), { ...nextCursor });
              },
              onMeta: ({ hasPendingWrites, fromCache }) => {
                setPendingFlags((prev) => ({ ...prev, [key]: hasPendingWrites }));
                setCacheFlags((prev) => ({ ...prev, [key]: fromCache }));
                if (!fromCache && !hasPendingWrites) {
                  setLastSyncedAt(new Date().toISOString());
                }
              },
              onError: (err) => {
                if (cancelled) return;
                // Silently skip live delta listener if composite index isn't deployed yet
                if (isMissingIndexError(err)) return;
                handleListenerAuthError(err, OperationType.LIST, path);
              },
            })
          );
        };

        attachLive(
          custPath,
          'customers',
          toPlainCustomer,
          (items) => setCustomers((prev) => sortByNameAsc(mergeUniqueById(prev, items))),
          'customersSyncMs'
        );
        attachLive(
          suppPath,
          'suppliers',
          toPlainSupplier,
          (items) => setSuppliers((prev) => sortByNameAsc(mergeUniqueById(prev, items))),
          'suppliersSyncMs'
        );
        attachLive(
          entPath,
          'entries',
          toPlainEntry,
          (items) => setEntries((prev) => dedupeEntries(mergeUniqueById(prev, items)).sort(compareEntriesDesc)),
          'entriesSyncMs'
        );
        attachLive(
          trashPath,
          'trash',
          toPlainTrashItem,
          (items) => {
            setTrash((prev) => sortByDateDesc(mergeUniqueById(prev, items)));
            applyTrashDeletions(items);
          },
          'trashSyncMs'
        );
      } catch (error) {
        if (cancelled) return;
        setSyncError('Could not sync with cloud. Showing saved local copy.');
        setDataReady(true);
        handleListenerAuthError(error, OperationType.LIST, `users/${uid}`);
      } finally {
        if (!cancelled) setIsSyncing(false);
      }
    };

    void runSync();

    return () => {
      cancelled = true;
      for (const unsub of unsubs) unsub();
    };
  }, [authReady, user, syncEpoch, refreshAccountPendingCount]);

  // Trigger a clean incremental sync (or explicit full reconciliation)
  const forceFullResync = useCallback(async () => {
    if (!user) {
      notify('Sign in with Google online to re-sync from cloud.', 'info');
      return;
    }
    if (!isOnline) {
      notify('No internet right now. Showing records saved on this device.', 'info');
      return;
    }
    forceFullSyncRef.current = true;
    setSyncEpoch((prev) => prev + 1);
    notify('Running full cloud reconciliation...', 'info');
  }, [user, isOnline, notify]);

  // Merge records fetched directly by server-side search/pagination into state without duplicates
  const mergeCloudRecords = useCallback(
    (payload: {
      entries?: LedgerEntry[];
      customers?: Customer[];
      suppliers?: Supplier[];
    }) => {
      if (payload.customers && payload.customers.length > 0) {
        setCustomers((prev) => sortByNameAsc(mergeUniqueById(prev, payload.customers!)));
      }
      if (payload.suppliers && payload.suppliers.length > 0) {
        setSuppliers((prev) => sortByNameAsc(mergeUniqueById(prev, payload.suppliers!)));
      }
      if (payload.entries && payload.entries.length > 0) {
        setEntries((prev) => dedupeEntries(mergeUniqueById(prev, payload.entries!)).sort(compareEntriesDesc));
      }
    },
    []
  );

  // Helper to commit imported/local datasets to Firestore in idempotent <=400-op batches
  const commitDatasetToCloud = useCallback(
    async (
      uid: string,
      dataset: {
        shopName?: string;
        ownerPhone?: string;
        customers: Customer[];
        suppliers: Supplier[];
        entries: LedgerEntry[];
        expenses: Expense[];
        trash?: TrashItem[];
      },
      existing?: {
        customers: Map<string, Customer>;
        suppliers: Map<string, Supplier>;
        entries: Map<string, LedgerEntry>;
        expenses: Map<string, Expense>;
        trash: Map<string, TrashItem>;
      }
    ): Promise<{
      customersAdded: number;
      customersUpdated: number;
      suppliersAdded: number;
      suppliersUpdated: number;
      entriesAdded: number;
      entriesUpdated: number;
      expensesAdded: number;
      expensesUpdated: number;
      trashRestored: number;
      failedRecords: string[];
    }> => {
      const existingCustomers = existing?.customers ?? new Map(customers.map((c) => [c.id, c]));
      const existingSuppliers = existing?.suppliers ?? new Map(suppliers.map((s) => [s.id, s]));
      const existingEntries = existing?.entries ?? new Map(entries.map((e) => [e.id, e]));
      const existingExpenses = existing?.expenses ?? new Map(expenses.map((ex) => [ex.id, ex]));
      const existingTrash = existing?.trash ?? new Map(trash.map((t) => [t.id, t]));

      const stats = {
        customersAdded: 0,
        customersUpdated: 0,
        suppliersAdded: 0,
        suppliersUpdated: 0,
        entriesAdded: 0,
        entriesUpdated: 0,
        expensesAdded: 0,
        expensesUpdated: 0,
        trashRestored: 0,
        failedRecords: [] as string[],
      };

      const nowMs = Date.now();

      // Ensure user profile exists without violating immutable createdAt rule
      if (dataset.shopName) {
        const cleanShop = dataset.shopName.trim().slice(0, LIMITS.shopName) || 'Rooh e Rawah';
        const cleanPhone = (dataset.ownerPhone || '').trim().slice(0, LIMITS.phone);
        const cleanEmail = (user?.email || '').slice(0, 254);
        const profileRef = doc(db, 'users', uid);
        try {
          if (profileExistsRef.current) {
            await updateDoc(profileRef, {
              shopName: cleanShop,
              ownerPhone: cleanPhone,
              email: cleanEmail,
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(
              profileRef,
              {
                ownerId: uid,
                shopName: cleanShop,
                ownerPhone: cleanPhone,
                email: cleanEmail,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              },
              { merge: false }
            );
            profileExistsRef.current = true;
          }
        } catch (err) {
          try {
            await updateDoc(profileRef, {
              shopName: cleanShop,
              ownerPhone: cleanPhone,
              email: cleanEmail,
              updatedAt: serverTimestamp(),
            });
          } catch {
            stats.failedRecords.push('Shop profile update failed');
            handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
          }
        }
      }

      const commitOps = async (
        ops: Array<{
          label: string;
          apply: (batch: ReturnType<typeof writeBatch>) => void;
          onSuccess: () => void;
        }>,
        pathLabel: string
      ) => {
        for (const chunk of chunkArray(ops, BATCH_CHUNK_SIZE)) {
          const batch = writeBatch(db);
          for (const op of chunk) op.apply(batch);
          try {
            if (isOnline) {
              await batch.commit();
            } else {
              void batch.commit().catch((err) => {
                handleFirestoreError(err, OperationType.WRITE, pathLabel);
              });
            }
            for (const op of chunk) op.onSuccess();
          } catch (err) {
            for (const op of chunk) stats.failedRecords.push(op.label);
            handleFirestoreError(err, OperationType.WRITE, pathLabel);
          }
        }
      };

      // Phase 1: customers + suppliers + expenses (so parentPartyExists passes for entries!)
      const partyOps: Array<{
        label: string;
        apply: (batch: ReturnType<typeof writeBatch>) => void;
        onSuccess: () => void;
      }> = [];

      for (const c of dataset.customers) {
        const prev = existingCustomers.get(c.id);
        const ref = doc(db, `users/${uid}/customers`, c.id);
        const openingBalance =
          typeof c.openingBalance === 'number' && Number.isFinite(c.openingBalance)
            ? roundCurrency2(c.openingBalance)
            : prev?.openingBalance;
        const fields = {
          name: c.name.trim().slice(0, LIMITS.name),
          phone: (c.phone || '').trim().slice(0, LIMITS.phone),
          cnic: (c.cnic || '').trim().slice(0, LIMITS.cnic),
          address: (c.address || '').trim().slice(0, LIMITS.address),
          notes: (c.notes || '').trim().slice(0, LIMITS.note),
          isInactive: Boolean(c.isInactive),
          ...(openingBalance !== undefined ? { openingBalance } : {}),
          version: prev ? safeNextVersion(prev.version) : c.version ?? 1,
          clientUpdatedAt: c.clientUpdatedAt ?? nowMs,
          updatedAt: serverTimestamp(),
        };
        if (prev) {
          partyOps.push({
            label: `Customer "${c.name}" (${c.id})`,
            apply: (batch) => batch.update(ref, fields),
            onSuccess: () => {
              stats.customersUpdated += 1;
            },
          });
        } else {
          partyOps.push({
            label: `Customer "${c.name}" (${c.id})`,
            apply: (batch) =>
              batch.set(ref, {
                ownerId: uid,
                ...fields,
                createdAt: serverTimestamp(),
              }),
            onSuccess: () => {
              stats.customersAdded += 1;
            },
          });
        }
      }

      for (const s of dataset.suppliers) {
        const prev = existingSuppliers.get(s.id);
        const ref = doc(db, `users/${uid}/suppliers`, s.id);
        const openingBalance =
          typeof s.openingBalance === 'number' && Number.isFinite(s.openingBalance)
            ? roundCurrency2(s.openingBalance)
            : prev?.openingBalance;
        const fields = {
          name: s.name.trim().slice(0, LIMITS.name),
          phone: (s.phone || '').trim().slice(0, LIMITS.phone),
          company: (s.company || '').trim().slice(0, LIMITS.company),
          notes: (s.notes || '').trim().slice(0, LIMITS.note),
          isInactive: Boolean(s.isInactive),
          ...(openingBalance !== undefined ? { openingBalance } : {}),
          version: prev ? safeNextVersion(prev.version) : s.version ?? 1,
          clientUpdatedAt: s.clientUpdatedAt ?? nowMs,
          updatedAt: serverTimestamp(),
        };
        if (prev) {
          partyOps.push({
            label: `Supplier "${s.name}" (${s.id})`,
            apply: (batch) => batch.update(ref, fields),
            onSuccess: () => {
              stats.suppliersUpdated += 1;
            },
          });
        } else {
          partyOps.push({
            label: `Supplier "${s.name}" (${s.id})`,
            apply: (batch) =>
              batch.set(ref, {
                ownerId: uid,
                ...fields,
                createdAt: serverTimestamp(),
              }),
            onSuccess: () => {
              stats.suppliersAdded += 1;
            },
          });
        }
      }

      for (const ex of dataset.expenses) {
        const prev = existingExpenses.get(ex.id);
        const ref = doc(db, `users/${uid}/expenses`, ex.id);
        const fields = {
          title: ex.title.trim().slice(0, LIMITS.title),
          category: ex.category,
          amount: roundCurrency2(Number(ex.amount)),
          note: (ex.note || '').trim().slice(0, LIMITS.note),
          expenseDate: ex.expenseDate,
          version: prev ? safeNextVersion(prev.version) : ex.version ?? 1,
          clientUpdatedAt: ex.clientUpdatedAt ?? nowMs,
          updatedAt: serverTimestamp(),
        };
        if (prev) {
          partyOps.push({
            label: `Expense "${ex.title}" (${ex.id})`,
            apply: (batch) => batch.update(ref, fields),
            onSuccess: () => {
              stats.expensesUpdated += 1;
            },
          });
        } else {
          partyOps.push({
            label: `Expense "${ex.title}" (${ex.id})`,
            apply: (batch) =>
              batch.set(ref, {
                ownerId: uid,
                ...fields,
                createdAt: serverTimestamp(),
              }),
            onSuccess: () => {
              stats.expensesAdded += 1;
            },
          });
        }
      }

      if (partyOps.length > 0) {
        await commitOps(partyOps, `users/${uid}`);
      }

      // Phase 2: ledger entries (update omits immutable ownerId, partyType, partyId, createdAt)
      const entryOps: Array<{
        label: string;
        apply: (batch: ReturnType<typeof writeBatch>) => void;
        onSuccess: () => void;
      }> = [];

      for (const en of dataset.entries) {
        const prev = existingEntries.get(en.id);
        const ref = doc(db, `users/${uid}/entries`, en.id);
        if (prev && (prev.partyType !== en.partyType || prev.partyId !== en.partyId)) {
          stats.failedRecords.push(
            `Entry ${en.id}: cannot change linked party (${prev.partyType}/${prev.partyId})`
          );
          continue;
        }
        const fields = {
          entryType: en.entryType,
          amount: roundCurrency2(Number(en.amount)),
          items: sanitizeItems(en.items || []),
          note: (en.note || '').trim().slice(0, LIMITS.note),
          entryDate: en.entryDate,
          version: prev ? safeNextVersion(prev.version) : en.version ?? 1,
          clientUpdatedAt: en.clientUpdatedAt ?? nowMs,
          updatedAt: serverTimestamp(),
        };
        if (prev) {
          entryOps.push({
            label: `Entry ${en.id}`,
            apply: (batch) => batch.update(ref, fields),
            onSuccess: () => {
              stats.entriesUpdated += 1;
            },
          });
        } else {
          entryOps.push({
            label: `Entry ${en.id}`,
            apply: (batch) =>
              batch.set(ref, {
                ownerId: uid,
                partyType: en.partyType,
                partyId: en.partyId,
                ...fields,
                createdAt: serverTimestamp(),
              }),
            onSuccess: () => {
              stats.entriesAdded += 1;
            },
          });
        }
      }

      if (entryOps.length > 0) {
        await commitOps(entryOps, `users/${uid}/entries`);
      }

      // Phase 3: Trash items (immutable once created, so only create missing IDs)
      const trashOps: Array<{
        label: string;
        apply: (batch: ReturnType<typeof writeBatch>) => void;
        onSuccess: () => void;
      }> = [];
      for (const t of dataset.trash || []) {
        if (existingTrash.has(t.id)) continue;
        const ref = doc(db, `users/${uid}/trash`, t.id);
        trashOps.push({
          label: `Trash "${t.title}" (${t.id})`,
          apply: (batch) =>
            batch.set(ref, {
              ownerId: uid,
              itemType: t.itemType,
              itemId: t.itemId,
              title: t.title.slice(0, LIMITS.title),
              subtitle: (t.subtitle || '').slice(0, 200),
              amount: roundCurrency2(Number(t.amount) || 0),
              entryCount: Math.max(0, Math.min(10000, Math.floor(Number(t.entryCount) || 0))),
              deletedDate: t.deletedDate || todayIsoDate(),
              payloadJson: t.payloadJson,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }),
          onSuccess: () => {
            stats.trashRestored += 1;
          },
        });
      }
      if (trashOps.length > 0) {
        await commitOps(trashOps, `users/${uid}/trash`);
      }

      return stats;
    },
    [isOnline, user?.email, customers, suppliers, entries, expenses, trash]
  );

  // Automatic flush of THIS account's offline edits once signed in online
  const syncAuthorizedOfflineMirror = useCallback(async () => {
    if (!user || !isOnline) return;
    const mirrorKey = getUserMirrorKey(user.uid);
    const snap = await idbLoadSnapshot(mirrorKey);
    if (!snap.hasUnsyncedLocalData) {
      skipMirrorSaveForUidRef.current = null;
      return;
    }
    const total =
      snap.customers.length + snap.suppliers.length + snap.entries.length + snap.expenses.length;
    if (total === 0) {
      await idbSaveSnapshot(mirrorKey, { ...snap, hasUnsyncedLocalData: false });
      skipMirrorSaveForUidRef.current = null;
      setPendingLocalCount(0);
      return;
    }
    setIsSyncing(true);
    try {
      const report = await commitDatasetToCloud(user.uid, snap);
      if (report.failedRecords.length === 0) {
        await idbSaveSnapshot(mirrorKey, { ...snap, hasUnsyncedLocalData: false });
        skipMirrorSaveForUidRef.current = null;
        setPendingLocalCount(0);
        setLastSyncedAt(new Date().toISOString());
        notify(`Synced ${total} offline record${total === 1 ? '' : 's'} to your cloud khata.`, 'success');
      } else {
        setSyncError(`${report.failedRecords.length} offline record(s) failed to upload.`);
      }
    } catch (err) {
      const classified = classifyAuthError(err);
      if (classified.requiresReauth) {
        setReauthRequired(true);
        setSyncError(classified.message);
      } else {
        setSyncError('Failed to upload offline records. Will retry when online.');
      }
    } finally {
      setIsSyncing(false);
    }
  }, [user, isOnline, commitDatasetToCloud, notify]);

  // Automatically sync pending writes when internet reconnects!
  useEffect(() => {
    if (!user || !isOnline) return;
    let active = true;
    const flush = async () => {
      await syncAuthorizedOfflineMirror();
      try {
        await waitForPendingWrites(db);
        if (active) {
          setSyncError(null);
          setLastSyncedAt(new Date().toISOString());
        }
      } catch (err) {
        const classified = classifyAuthError(err);
        if (active && classified.requiresReauth) {
          setReauthRequired(true);
          setSyncError(classified.message);
        }
      }
    };
    void flush();
    return () => {
      active = false;
    };
  }, [user, isOnline, syncAuthorizedOfflineMirror]);

  // --- Conflict helper (strictly tagged with active ownerId) ---
  const recordConflict = useCallback(
    (conflict: SyncConflict) => {
      const scoped: SyncConflict = {
        ...conflict,
        ownerId: activeUid || undefined,
      };
      setConflicts((prev) => [scoped, ...prev.filter((c) => c.id !== scoped.id)]);
      void idbSaveConflict(scoped);
      notify(
        `Conflict detected for "${scoped.title}". Open Backup & Sync to choose which copy to keep.`,
        'error'
      );
    },
    [activeUid, notify]
  );

  // --- Auth & PIN lock actions ---
  const handleSignInGoogle = useCallback(async () => {
    setAuthError(null);
    if (!isOnline) {
      setAuthError('No internet connection. Connect online to sign in with Google.');
      return;
    }
    try {
      const result = await signInWithPopup(auth, googleProvider);
      if (!result.user.emailVerified) {
        await signOut(auth).catch(() => {});
        setAuthError(
          'Your Google email address is not verified. Please verify it with Google first.'
        );
        return;
      }
      explicitSignOutRef.current = false;
      setReauthRequired(false);
      setSignedOutOfflineNotice(false);
      setOfflineSessionActive(false);
      setLocalOfflineUnlocked(false);
      setPinUnlockedUid(result.user.uid);
      notify('Signed in securely. Offline changes will auto-sync.', 'success');
    } catch (error) {
      const classified = classifyAuthError(error);
      if (!classified.cancelled) {
        setAuthError(classified.message);
      }
    }
  }, [isOnline, notify]);

  const handleContinueOfflineAuthorized = useCallback(async () => {
    setAuthError(null);
    const lastUid = await getLastActiveOfflineUid();
    const stored = lastUid ? await loadOfflineProfile(lastUid) : null;
    if (!canUseOfflineSession(stored)) {
      setOfflineProfile(stored);
      setOfflineSessionActive(false);
      setAuthError('Sign in with Google online to reopen that account, or use offline mode with your local password.');
      return;
    }
    setLocalOfflineUnlocked(false);
    setOfflineProfile(stored);
    setOfflineSessionActive(true);
    setPinUnlockedUid(null);
  }, []);

  const createOfflinePassword = useCallback(
    async (password: string): Promise<{ ok: boolean; error: string | null }> => {
      try {
        const record = await createOfflinePasswordRecord(password);
        await saveOfflinePasswordRecord(record);
        setOfflinePasswordRecord(record);
        setOfflineSessionActive(false);
        setLocalOfflineUnlocked(true);
        notify('Offline password saved. Local khata unlocked.', 'success');
        return { ok: true, error: null };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not save offline password.',
        };
      }
    },
    [notify]
  );

  const unlockOfflineWithPassword = useCallback(
    async (
      password: string
    ): Promise<{ ok: boolean; error: string | null; lockoutRemainingMs: number }> => {
      const latest = (await loadOfflinePasswordRecord()) ?? offlinePasswordRecord;
      if (!latest) {
        return { ok: false, error: 'Create an offline password first.', lockoutRemainingMs: 0 };
      }
      const res = await verifyOfflinePasswordWithLockout(password, latest);
      await saveOfflinePasswordRecord(res.nextRecord);
      setOfflinePasswordRecord(res.nextRecord);
      if (res.ok) {
        setOfflineSessionActive(false);
        setLocalOfflineUnlocked(true);
      }
      return {
        ok: res.ok,
        error: res.error,
        lockoutRemainingMs: res.lockoutRemainingMs,
      };
    },
    [offlinePasswordRecord]
  );

  const changeOfflinePassword = useCallback(
    async (
      currentPassword: string,
      newPassword: string
    ): Promise<{ ok: boolean; error: string | null }> => {
      const latest = (await loadOfflinePasswordRecord()) ?? offlinePasswordRecord;
      if (!latest) {
        return createOfflinePassword(newPassword);
      }
      const check = await verifyOfflinePasswordWithLockout(currentPassword, latest);
      if (!check.ok) {
        await saveOfflinePasswordRecord(check.nextRecord);
        setOfflinePasswordRecord(check.nextRecord);
        return { ok: false, error: check.error || 'Current offline password is incorrect.' };
      }
      try {
        const updated = await createOfflinePasswordRecord(newPassword);
        await saveOfflinePasswordRecord(updated);
        setOfflinePasswordRecord(updated);
        notify('Offline password updated.', 'success');
        return { ok: true, error: null };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not update offline password.',
        };
      }
    },
    [offlinePasswordRecord, createOfflinePassword, notify]
  );

  const handleSignOut = useCallback(async () => {
    const uidToMark = activeUid && activeUid !== LOCAL_OFFLINE_WORKSPACE_UID ? activeUid : null;
    const wasLocalOffline = localOfflineUnlocked && !user;
    explicitSignOutRef.current = true;
    try {
      if (!wasLocalOffline) {
        if (uidToMark) {
          const existing = await loadOfflineProfile(uidToMark);
          if (existing) {
            await saveOfflineProfile({
              ...existing,
              loggedOutAt: new Date().toISOString(),
            });
            setOfflineProfile({
              ...existing,
              loggedOutAt: new Date().toISOString(),
            });
          }
        }
        await clearLastActiveOfflineUid();
        await signOut(auth).catch(() => {});
      }
    } finally {
      setUser(null);
      setOfflineSessionActive(false);
      setLocalOfflineUnlocked(false);
      setPinUnlockedUid(null);
      setReauthRequired(false);
      if (!wasLocalOffline) {
        setSignedOutOfflineNotice(true);
      }
      resetInMemoryState();
      notify(
        wasLocalOffline
          ? 'Offline khata locked. Enter your password anytime to reopen it.'
          : 'Signed out. Your cloud and device records are preserved safely.',
        'info'
      );
    }
  }, [activeUid, localOfflineUnlocked, user, resetInMemoryState, notify]);

  const unlockWithPin = useCallback(
    async (pin: string): Promise<{ ok: boolean; error: string | null; lockoutRemainingMs: number }> => {
      if (!activeUid) {
        return { ok: false, error: 'Sign in with Google online first.', lockoutRemainingMs: 0 };
      }
      const latest = (await loadOfflineProfile(activeUid)) ?? offlineProfile;
      if (!latest || latest.uid !== activeUid || !canUseOfflineSession(latest)) {
        return { ok: false, error: 'Offline session expired. Sign in with Google online.', lockoutRemainingMs: 0 };
      }
      const result = await verifyPinWithLockout(pin, latest);
      await saveOfflineProfile(result.nextProfile);
      setOfflineProfile(result.nextProfile);
      if (result.ok) {
        setPinUnlockedUid(activeUid);
      }
      return {
        ok: result.ok,
        error: result.error,
        lockoutRemainingMs: result.lockoutRemainingMs,
      };
    },
    [activeUid, offlineProfile]
  );

  const enableOrChangePin = useCallback(
    async (pin: string): Promise<{ ok: boolean; error: string | null }> => {
      if (!user || !isOnline) {
        return {
          ok: false,
          error: 'Sign in with Google while online to set or change your offline PIN.',
        };
      }
      try {
        const verifier = await createPinVerifier(pin, PIN_PBKDF2_ITERATIONS);
        const existing = (await loadOfflineProfile(user.uid)) ??
          createOrUpdateOnlineOfflineProfile(offlineProfile, {
            uid: user.uid,
            email: user.email || '',
            displayName: user.displayName || user.email || 'Shop Owner',
            emailVerified: true,
          });
        const next: AuthorizedOfflineProfile = {
          ...existing,
          pinEnabled: true,
          pinSaltBase64: verifier.saltBase64,
          pinHashBase64: verifier.hashBase64,
          pinIterations: verifier.iterations,
          failedPinAttempts: 0,
          lockoutUntilMs: 0,
        };
        await saveOfflineProfile(next);
        setOfflineProfile(next);
        setPinUnlockedUid(user.uid);
        notify('Offline 4-digit PIN lock saved.', 'success');
        return { ok: true, error: null };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not save PIN.',
        };
      }
    },
    [user, isOnline, offlineProfile, notify]
  );

  const disablePin = useCallback(async (): Promise<{ ok: boolean; error: string | null }> => {
    if (!user || !isOnline) {
      return {
        ok: false,
        error: 'Sign in with Google while online to turn off your offline PIN.',
      };
    }
    const existing = await loadOfflineProfile(user.uid);
    if (!existing) return { ok: true, error: null };
    const next: AuthorizedOfflineProfile = {
      ...existing,
      pinEnabled: false,
      pinSaltBase64: null,
      pinHashBase64: null,
      failedPinAttempts: 0,
      lockoutUntilMs: 0,
    };
    await saveOfflineProfile(next);
    setOfflineProfile(next);
    setPinUnlockedUid(user.uid);
    notify('Offline PIN lock turned off.', 'info');
    return { ok: true, error: null };
  }, [user, isOnline, notify]);

  const handleManualSync = useCallback(async () => {
    if (!user) {
      notify('Connect to the internet and sign in with Google to sync.', 'info');
      return;
    }
    if (!isOnline) {
      notify('No internet right now. Data stays auto-saved on this device.', 'info');
      return;
    }
    setIsSyncing(true);
    try {
      await syncAuthorizedOfflineMirror();
      await waitForPendingWrites(db);
      setLastSyncedAt(new Date().toISOString());
      setSyncError(null);
      setReauthRequired(false);
      notify('All changes are synced to the cloud.', 'success');
    } catch (err) {
      const classified = classifyAuthError(err);
      if (classified.requiresReauth) {
        setReauthRequired(true);
        setSyncError(classified.message);
        notify('Session expired. Sign in again to resume cloud sync.', 'error');
      } else {
        setSyncError('Sync could not finish. Your data stays safe locally.');
        notify('Sync paused. Local copy is safe.', 'error');
      }
    } finally {
      setIsSyncing(false);
    }
  }, [user, isOnline, syncAuthorizedOfflineMirror, notify]);

  // --- CRUD Actions (Instant offline-first + optimistic conflict detection) ---
  const updateShopProfile = useCallback(
    (nextShopName: string, nextOwnerPhone: string) => {
      const cleanName = nextShopName.trim().slice(0, LIMITS.shopName) || 'Rooh e Rawah';
      const cleanPhone = nextOwnerPhone.trim().slice(0, LIMITS.phone);
      setShopName(cleanName);
      setOwnerPhone(cleanPhone);

      if (user) {
        const ref = doc(db, 'users', user.uid);
        const cleanEmail = (user.email || '').slice(0, 254);
        if (profileExistsRef.current) {
          void updateDoc(ref, {
            shopName: cleanName,
            ownerPhone: cleanPhone,
            email: cleanEmail,
            updatedAt: serverTimestamp(),
          }).catch((err) => handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`));
        } else {
          void setDoc(
            ref,
            {
              ownerId: user.uid,
              shopName: cleanName,
              ownerPhone: cleanPhone,
              email: cleanEmail,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
            { merge: false }
          )
            .then(() => {
              profileExistsRef.current = true;
            })
            .catch(() => {
              void updateDoc(ref, {
                shopName: cleanName,
                ownerPhone: cleanPhone,
                email: cleanEmail,
                updatedAt: serverTimestamp(),
              }).catch((err) => handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`));
            });
        }
      } else {
        saveOfflineAccountState({ shopName: cleanName, ownerPhone: cleanPhone });
      }
      notify(isOnline && user ? 'Shop details saved.' : 'Saved locally on this device.', 'success');
    },
    [user, isOnline, saveOfflineAccountState, notify]
  );

  const saveCustomer = useCallback(
    (input: {
      id?: string;
      name: string;
      phone: string;
      cnic: string;
      address: string;
      notes: string;
      isInactive?: boolean;
      openingBalance?: number;
      baseVersion?: number;
      baseUpdatedAt?: number;
      forceOverwrite?: boolean;
    }) => {
      const uid = activeUid || 'local';
      const id = input.id || generateSafeId('cust');
      const existing = input.id ? customers.find((c) => c.id === input.id) : undefined;
      const nowMs = Date.now();
      const nextVersion = existing ? safeNextVersion(existing.version) : 1;

      if (
        existing &&
        !input.forceOverwrite &&
        input.baseVersion !== undefined &&
        hasConcurrentConflict({
          baseVersion: input.baseVersion,
          serverVersion: existing.version ?? 1,
          baseUpdatedAt: input.baseUpdatedAt ?? 0,
          serverUpdatedAt: existing.clientUpdatedAt ?? 0,
        })
      ) {
        const localPayload: Record<string, unknown> = {
          name: input.name.trim().slice(0, LIMITS.name),
          phone: input.phone.trim().slice(0, LIMITS.phone),
          cnic: input.cnic.trim().slice(0, LIMITS.cnic),
          address: input.address.trim().slice(0, LIMITS.address),
          notes: input.notes.trim().slice(0, LIMITS.note),
          isInactive: Boolean(input.isInactive),
          ...(existing.openingBalance !== undefined ? { openingBalance: existing.openingBalance } : {}),
        };
        const cloudPayload: Record<string, unknown> = {
          name: existing.name,
          phone: existing.phone,
          cnic: existing.cnic,
          address: existing.address,
          notes: existing.notes,
          isInactive: existing.isInactive,
          ...(existing.openingBalance !== undefined ? { openingBalance: existing.openingBalance } : {}),
        };
        recordConflict({
          id: `conflict_customer_${id}`,
          recordType: 'customer',
          recordId: id,
          title: existing.name,
          detectedAt: new Date().toISOString(),
          localSummary: summarizeRecord('customer', localPayload),
          cloudSummary: summarizeRecord('customer', cloudPayload),
          localPayload,
          cloudPayload,
        });
        return id;
      }

      const openingBalance =
        input.openingBalance !== undefined
          ? roundCurrency2(input.openingBalance)
          : existing?.openingBalance;

      const record: Customer = {
        id,
        ownerId: uid,
        name: input.name.trim().slice(0, LIMITS.name),
        phone: input.phone.trim().slice(0, LIMITS.phone),
        cnic: input.cnic.trim().slice(0, LIMITS.cnic),
        address: input.address.trim().slice(0, LIMITS.address),
        notes: input.notes.trim().slice(0, LIMITS.note),
        isInactive: Boolean(input.isInactive),
        ...(openingBalance !== undefined ? { openingBalance } : {}),
        version: nextVersion,
        clientUpdatedAt: nowMs,
      };

      if (user) {
        const ref = doc(db, `users/${uid}/customers`, id);
        if (input.id) {
          void updateDoc(ref, {
            name: record.name,
            phone: record.phone,
            cnic: record.cnic,
            address: record.address,
            notes: record.notes,
            isInactive: record.isInactive,
            ...(openingBalance !== undefined ? { openingBalance } : {}),
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
            updatedAt: serverTimestamp(),
          }).catch((err) => handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/customers/${id}`));
        } else {
          void setDoc(ref, {
            ownerId: uid,
            name: record.name,
            phone: record.phone,
            cnic: record.cnic,
            address: record.address,
            notes: record.notes,
            isInactive: record.isInactive,
            ...(openingBalance !== undefined ? { openingBalance } : {}),
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch((err) => handleFirestoreError(err, OperationType.CREATE, `users/${uid}/customers/${id}`));
        }
        setCustomers((prev) =>
          sortByNameAsc(input.id ? prev.map((c) => (c.id === id ? record : c)) : [...prev, record])
        );
      } else {
        const nextList = sortByNameAsc(
          input.id ? customers.map((c) => (c.id === id ? record : c)) : [...customers, record]
        );
        setCustomers(nextList);
        saveOfflineAccountState({ customers: nextList });
      }
      notify(
        input.id
          ? 'Customer updated.'
          : isOnline && user
            ? 'Customer added and synced.'
            : 'Customer saved offline.'
      );
      return id;
    },
    [user, customers, isOnline, saveOfflineAccountState, recordConflict, notify]
  );

  const toggleCustomerInactive = useCallback(
    (customer: Customer) => {
      saveCustomer({
        ...customer,
        isInactive: !customer.isInactive,
        baseVersion: customer.version ?? 1,
        baseUpdatedAt: customer.clientUpdatedAt ?? 0,
      });
    },
    [saveCustomer]
  );

  const deleteCustomer = useCallback(
    (customerId: string) => {
      const target = customers.find((c) => c.id === customerId);
      if (!target) return;
      const uid = activeUid || 'local';
      const linkedEntries = entries.filter(
        (e) => e.partyType === 'customer' && e.partyId === customerId
      );
      const balance = calculatePartyBalance(
        entries,
        'customer',
        customerId,
        target.openingBalance ?? 0
      );
      const subtitleParts = [
        target.phone,
        target.cnic,
        `${linkedEntries.length} ${linkedEntries.length === 1 ? 'entry' : 'entries'}`,
      ].filter(Boolean);
      const trashId = generateSafeId('trash');
      const trashRecord: TrashItem = {
        id: trashId,
        ownerId: uid,
        itemType: 'customer',
        itemId: target.id,
        title: target.name.slice(0, LIMITS.title),
        subtitle: subtitleParts.join(' · ').slice(0, 200),
        amount: balance,
        entryCount: linkedEntries.length,
        deletedDate: todayIsoDate(),
        payloadJson: buildSafeTrashPayload({
          party: stripUndefinedForCloud({ ...target, createdAt: undefined, updatedAt: undefined }),
          entries: linkedEntries.map((en) =>
            stripUndefinedForCloud({ ...en, createdAt: undefined, updatedAt: undefined })
          ),
        }),
      };

      if (user) {
        void setDoc(doc(db, `users/${uid}/trash`, trashId), {
          ownerId: uid,
          itemType: trashRecord.itemType,
          itemId: trashRecord.itemId,
          title: trashRecord.title,
          subtitle: trashRecord.subtitle,
          amount: trashRecord.amount,
          entryCount: trashRecord.entryCount,
          deletedDate: trashRecord.deletedDate,
          payloadJson: trashRecord.payloadJson,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch((err) => handleFirestoreError(err, OperationType.CREATE, `users/${uid}/trash/${trashId}`));

        const allRefs = [
          ...linkedEntries.map((en) => doc(db, `users/${uid}/entries`, en.id)),
          doc(db, `users/${uid}/customers`, customerId),
        ];
        for (const chunk of chunkArray(allRefs, BATCH_CHUNK_SIZE)) {
          const batch = writeBatch(db);
          for (const ref of chunk) batch.delete(ref);
          void batch.commit().catch((err) =>
            handleFirestoreError(err, OperationType.DELETE, `users/${uid}/customers/${customerId}`)
          );
        }
        setCustomers((prev) => prev.filter((c) => c.id !== customerId));
        setEntries((prev) =>
          prev.filter((e) => !(e.partyType === 'customer' && e.partyId === customerId))
        );
        setTrash((prev) => sortByDateDesc([trashRecord, ...prev.filter((t) => t.id !== trashRecord.id)]));
      } else {
        const nextCustomers = customers.filter((c) => c.id !== customerId);
        const nextEntries = entries.filter(
          (e) => !(e.partyType === 'customer' && e.partyId === customerId)
        );
        const nextTrash = sortByDateDesc([trashRecord, ...trash]);
        setCustomers(nextCustomers);
        setEntries(nextEntries);
        setTrash(nextTrash);
        saveOfflineAccountState({ customers: nextCustomers, entries: nextEntries, trash: nextTrash });
      }
      notify(`Moved ${target.name} to Trash box. Restore anytime.`, 'info');
    },
    [user, customers, entries, trash, saveOfflineAccountState, notify]
  );

  const saveSupplier = useCallback(
    (input: {
      id?: string;
      name: string;
      phone: string;
      company: string;
      notes: string;
      isInactive?: boolean;
      openingBalance?: number;
      baseVersion?: number;
      baseUpdatedAt?: number;
      forceOverwrite?: boolean;
    }) => {
      const uid = activeUid || 'local';
      const id = input.id || generateSafeId('supp');
      const existing = input.id ? suppliers.find((s) => s.id === input.id) : undefined;
      const nowMs = Date.now();
      const nextVersion = existing ? safeNextVersion(existing.version) : 1;

      if (
        existing &&
        !input.forceOverwrite &&
        input.baseVersion !== undefined &&
        hasConcurrentConflict({
          baseVersion: input.baseVersion,
          serverVersion: existing.version ?? 1,
          baseUpdatedAt: input.baseUpdatedAt ?? 0,
          serverUpdatedAt: existing.clientUpdatedAt ?? 0,
        })
      ) {
        const localPayload: Record<string, unknown> = {
          name: input.name.trim().slice(0, LIMITS.name),
          phone: input.phone.trim().slice(0, LIMITS.phone),
          company: input.company.trim().slice(0, LIMITS.company),
          notes: input.notes.trim().slice(0, LIMITS.note),
          isInactive: Boolean(input.isInactive),
          ...(existing.openingBalance !== undefined ? { openingBalance: existing.openingBalance } : {}),
        };
        const cloudPayload: Record<string, unknown> = {
          name: existing.name,
          phone: existing.phone,
          company: existing.company,
          notes: existing.notes,
          isInactive: existing.isInactive,
          ...(existing.openingBalance !== undefined ? { openingBalance: existing.openingBalance } : {}),
        };
        recordConflict({
          id: `conflict_supplier_${id}`,
          recordType: 'supplier',
          recordId: id,
          title: existing.name,
          detectedAt: new Date().toISOString(),
          localSummary: summarizeRecord('supplier', localPayload),
          cloudSummary: summarizeRecord('supplier', cloudPayload),
          localPayload,
          cloudPayload,
        });
        return id;
      }

      const openingBalance =
        input.openingBalance !== undefined
          ? roundCurrency2(input.openingBalance)
          : existing?.openingBalance;

      const record: Supplier = {
        id,
        ownerId: uid,
        name: input.name.trim().slice(0, LIMITS.name),
        phone: input.phone.trim().slice(0, LIMITS.phone),
        company: input.company.trim().slice(0, LIMITS.company),
        notes: input.notes.trim().slice(0, LIMITS.note),
        isInactive: Boolean(input.isInactive),
        ...(openingBalance !== undefined ? { openingBalance } : {}),
        version: nextVersion,
        clientUpdatedAt: nowMs,
      };

      if (user) {
        const ref = doc(db, `users/${uid}/suppliers`, id);
        if (input.id) {
          void updateDoc(ref, {
            name: record.name,
            phone: record.phone,
            company: record.company,
            notes: record.notes,
            isInactive: record.isInactive,
            ...(openingBalance !== undefined ? { openingBalance } : {}),
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
            updatedAt: serverTimestamp(),
          }).catch((err) => handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/suppliers/${id}`));
        } else {
          void setDoc(ref, {
            ownerId: uid,
            name: record.name,
            phone: record.phone,
            company: record.company,
            notes: record.notes,
            isInactive: record.isInactive,
            ...(openingBalance !== undefined ? { openingBalance } : {}),
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch((err) => handleFirestoreError(err, OperationType.CREATE, `users/${uid}/suppliers/${id}`));
        }
        setSuppliers((prev) =>
          sortByNameAsc(input.id ? prev.map((s) => (s.id === id ? record : s)) : [...prev, record])
        );
      } else {
        const nextList = sortByNameAsc(
          input.id ? suppliers.map((s) => (s.id === id ? record : s)) : [...suppliers, record]
        );
        setSuppliers(nextList);
        saveOfflineAccountState({ suppliers: nextList });
      }
      notify(input.id ? 'Supplier updated.' : isOnline && user ? 'Supplier added.' : 'Supplier saved offline.');
      return id;
    },
    [user, suppliers, isOnline, saveOfflineAccountState, recordConflict, notify]
  );

  const deleteSupplier = useCallback(
    (supplierId: string) => {
      const target = suppliers.find((s) => s.id === supplierId);
      if (!target) return;
      const uid = activeUid || 'local';
      const linkedEntries = entries.filter(
        (e) => e.partyType === 'supplier' && e.partyId === supplierId
      );
      const balance = calculatePartyBalance(
        entries,
        'supplier',
        supplierId,
        target.openingBalance ?? 0
      );
      const subtitleParts = [
        target.company,
        target.phone,
        `${linkedEntries.length} ${linkedEntries.length === 1 ? 'entry' : 'entries'}`,
      ].filter(Boolean);
      const trashId = generateSafeId('trash');
      const trashRecord: TrashItem = {
        id: trashId,
        ownerId: uid,
        itemType: 'supplier',
        itemId: target.id,
        title: target.name.slice(0, LIMITS.title),
        subtitle: subtitleParts.join(' · ').slice(0, 200),
        amount: balance,
        entryCount: linkedEntries.length,
        deletedDate: todayIsoDate(),
        payloadJson: buildSafeTrashPayload({
          party: stripUndefinedForCloud({ ...target, createdAt: undefined, updatedAt: undefined }),
          entries: linkedEntries.map((en) =>
            stripUndefinedForCloud({ ...en, createdAt: undefined, updatedAt: undefined })
          ),
        }),
      };

      if (user) {
        void setDoc(doc(db, `users/${uid}/trash`, trashId), {
          ownerId: uid,
          itemType: trashRecord.itemType,
          itemId: trashRecord.itemId,
          title: trashRecord.title,
          subtitle: trashRecord.subtitle,
          amount: trashRecord.amount,
          entryCount: trashRecord.entryCount,
          deletedDate: trashRecord.deletedDate,
          payloadJson: trashRecord.payloadJson,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch((err) => handleFirestoreError(err, OperationType.CREATE, `users/${uid}/trash/${trashId}`));

        const allRefs = [
          ...linkedEntries.map((en) => doc(db, `users/${uid}/entries`, en.id)),
          doc(db, `users/${uid}/suppliers`, supplierId),
        ];
        for (const chunk of chunkArray(allRefs, BATCH_CHUNK_SIZE)) {
          const batch = writeBatch(db);
          for (const ref of chunk) batch.delete(ref);
          void batch.commit().catch((err) =>
            handleFirestoreError(err, OperationType.DELETE, `users/${uid}/suppliers/${supplierId}`)
          );
        }
        setSuppliers((prev) => prev.filter((s) => s.id !== supplierId));
        setEntries((prev) =>
          prev.filter((e) => !(e.partyType === 'supplier' && e.partyId === supplierId))
        );
        setTrash((prev) => sortByDateDesc([trashRecord, ...prev.filter((t) => t.id !== trashRecord.id)]));
      } else {
        const nextSuppliers = suppliers.filter((s) => s.id !== supplierId);
        const nextEntries = entries.filter(
          (e) => !(e.partyType === 'supplier' && e.partyId === supplierId)
        );
        const nextTrash = sortByDateDesc([trashRecord, ...trash]);
        setSuppliers(nextSuppliers);
        setEntries(nextEntries);
        setTrash(nextTrash);
        saveOfflineAccountState({ suppliers: nextSuppliers, entries: nextEntries, trash: nextTrash });
      }
      notify(`Moved ${target.name} to Trash box. Restore anytime.`, 'info');
    },
    [user, suppliers, entries, trash, saveOfflineAccountState, notify]
  );

  const saveEntry = useCallback(
    (input: {
      id?: string;
      partyType: PartyType;
      partyId: string;
      entryType: LedgerEntry['entryType'];
      amount: number;
      items: LedgerEntry['items'];
      note: string;
      entryDate: string;
      baseVersion?: number;
      baseUpdatedAt?: number;
      forceOverwrite?: boolean;
    }) => {
      const uid = activeUid || 'local';
      const id = input.id || generateSafeId('ent');
      const existing = input.id ? entries.find((e) => e.id === input.id) : undefined;
      const cleanedItems = sanitizeItems(input.items || []);
      const computedAmount =
        cleanedItems.length > 0 ? calculateItemsTotal(cleanedItems) : Number(input.amount);
      const amount = roundCurrency2(computedAmount);
      const nowMs = Date.now();
      const nextVersion = existing ? safeNextVersion(existing.version) : 1;

      if (
        existing &&
        !input.forceOverwrite &&
        input.baseVersion !== undefined &&
        hasConcurrentConflict({
          baseVersion: input.baseVersion,
          serverVersion: existing.version ?? 1,
          baseUpdatedAt: input.baseUpdatedAt ?? 0,
          serverUpdatedAt: existing.clientUpdatedAt ?? 0,
        })
      ) {
        const localPayload: Record<string, unknown> = {
          partyType: input.partyType,
          partyId: input.partyId,
          entryType: input.entryType,
          amount,
          items: cleanedItems,
          note: input.note.trim().slice(0, LIMITS.note),
          entryDate: input.entryDate || todayIsoDate(),
        };
        const cloudPayload: Record<string, unknown> = {
          partyType: existing.partyType,
          partyId: existing.partyId,
          entryType: existing.entryType,
          amount: existing.amount,
          items: existing.items,
          note: existing.note,
          entryDate: existing.entryDate,
        };
        recordConflict({
          id: `conflict_entry_${id}`,
          recordType: 'entry',
          recordId: id,
          title: `Entry ${formatPKR(amount)}`,
          detectedAt: new Date().toISOString(),
          localSummary: summarizeRecord('entry', localPayload),
          cloudSummary: summarizeRecord('entry', cloudPayload),
          localPayload,
          cloudPayload,
        });
        return;
      }

      const record: LedgerEntry = {
        id,
        ownerId: uid,
        partyType: input.partyType,
        partyId: input.partyId,
        entryType: input.entryType,
        amount,
        items: cleanedItems,
        note: input.note.trim().slice(0, LIMITS.note),
        entryDate: input.entryDate || todayIsoDate(),
        version: nextVersion,
        clientUpdatedAt: nowMs,
      };

      if (user) {
        const ref = doc(db, `users/${uid}/entries`, id);
        if (input.id) {
          void updateDoc(ref, {
            entryType: record.entryType,
            amount: record.amount,
            items: record.items,
            note: record.note,
            entryDate: record.entryDate,
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
            updatedAt: serverTimestamp(),
          }).catch((err) => handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/entries/${id}`));
        } else {
          void setDoc(ref, {
            ownerId: uid,
            partyType: record.partyType,
            partyId: record.partyId,
            entryType: record.entryType,
            amount: record.amount,
            items: record.items,
            note: record.note,
            entryDate: record.entryDate,
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch((err) => handleFirestoreError(err, OperationType.CREATE, `users/${uid}/entries/${id}`));
        }
        setEntries((prev) =>
          (input.id ? prev.map((e) => (e.id === id ? record : e)) : [record, ...prev]).sort(
            compareEntriesDesc
          )
        );
      } else {
        const nextList = sortByDateDesc(
          input.id ? entries.map((e) => (e.id === id ? record : e)) : [record, ...entries]
        );
        setEntries(nextList);
        saveOfflineAccountState({ entries: nextList });
      }
      notify(isOnline && user ? 'Entry saved.' : 'Entry saved offline — will auto-sync.');
    },
    [user, entries, isOnline, saveOfflineAccountState, recordConflict, notify]
  );

  const deleteEntry = useCallback(
    (entryId: string) => {
      const target = entries.find((e) => e.id === entryId);
      if (!target) return;
      const uid = activeUid || 'local';
      const parentName =
        target.partyType === 'customer'
          ? customers.find((c) => c.id === target.partyId)?.name || 'Customer'
          : suppliers.find((s) => s.id === target.partyId)?.name || 'Supplier';
      const typeLabel =
        target.entryType === 'payment'
          ? target.partyType === 'customer'
            ? 'Payment received'
            : 'Payment paid'
          : target.entryType === 'purchase'
            ? 'Maal bill'
            : 'Udhaar';
      const trashId = generateSafeId('trash');
      const trashRecord: TrashItem = {
        id: trashId,
        ownerId: uid,
        itemType: 'entry',
        itemId: target.id,
        title: `${parentName} — ${typeLabel}`.slice(0, LIMITS.title),
        subtitle: [formatDisplayDate(target.entryDate), target.note].filter(Boolean).join(' · ').slice(0, 200),
        amount: target.amount,
        entryCount: 1,
        deletedDate: todayIsoDate(),
        payloadJson: buildSafeTrashPayload({
          entry: stripUndefinedForCloud({ ...target, createdAt: undefined, updatedAt: undefined }),
        }),
      };

      if (user) {
        void setDoc(doc(db, `users/${uid}/trash`, trashId), {
          ownerId: uid,
          itemType: trashRecord.itemType,
          itemId: trashRecord.itemId,
          title: trashRecord.title,
          subtitle: trashRecord.subtitle,
          amount: trashRecord.amount,
          entryCount: trashRecord.entryCount,
          deletedDate: trashRecord.deletedDate,
          payloadJson: trashRecord.payloadJson,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch((err) => handleFirestoreError(err, OperationType.CREATE, `users/${uid}/trash/${trashId}`));

        void deleteDoc(doc(db, `users/${uid}/entries`, entryId)).catch((err) =>
          handleFirestoreError(err, OperationType.DELETE, `users/${uid}/entries/${entryId}`)
        );
        setEntries((prev) => prev.filter((e) => e.id !== entryId));
        setTrash((prev) => sortByDateDesc([trashRecord, ...prev.filter((t) => t.id !== trashRecord.id)]));
      } else {
        const nextEntries = entries.filter((e) => e.id !== entryId);
        const nextTrash = sortByDateDesc([trashRecord, ...trash]);
        setEntries(nextEntries);
        setTrash(nextTrash);
        saveOfflineAccountState({ entries: nextEntries, trash: nextTrash });
      }
      notify('Entry moved to Trash box. Restore anytime.', 'info');
    },
    [user, entries, customers, suppliers, trash, saveOfflineAccountState, notify]
  );

  const resolveConflict = useCallback(
    (conflictId: string, resolution: 'local' | 'cloud') => {
      const conflict = conflicts.find((c) => c.id === conflictId);
      if (!conflict) return;
      if (resolution === 'local') {
        const p = conflict.localPayload;
        if (conflict.recordType === 'customer') {
          saveCustomer({
            id: conflict.recordId,
            name: String(p.name || ''),
            phone: String(p.phone || ''),
            cnic: String(p.cnic || ''),
            address: String(p.address || ''),
            notes: String(p.notes || ''),
            isInactive: Boolean(p.isInactive),
            openingBalance: typeof p.openingBalance === 'number' ? p.openingBalance : undefined,
            forceOverwrite: true,
          });
        } else if (conflict.recordType === 'supplier') {
          saveSupplier({
            id: conflict.recordId,
            name: String(p.name || ''),
            phone: String(p.phone || ''),
            company: String(p.company || ''),
            notes: String(p.notes || ''),
            isInactive: Boolean(p.isInactive),
            openingBalance: typeof p.openingBalance === 'number' ? p.openingBalance : undefined,
            forceOverwrite: true,
          });
        } else if (conflict.recordType === 'entry') {
          saveEntry({
            id: conflict.recordId,
            partyType: p.partyType === 'supplier' ? 'supplier' : 'customer',
            partyId: String(p.partyId || ''),
            entryType:
              p.entryType === 'payment'
                ? 'payment'
                : p.partyType === 'supplier'
                  ? 'purchase'
                  : 'udhaar',
            amount: Number(p.amount) || 0,
            items: Array.isArray(p.items) ? (p.items as LedgerEntry['items']) : [],
            note: String(p.note || ''),
            entryDate: String(p.entryDate || todayIsoDate()),
            forceOverwrite: true,
          });
        }
      }
      setConflicts((prev) => prev.filter((c) => c.id !== conflictId));
      void idbDeleteConflict(conflictId);
      notify(
        resolution === 'local' ? 'Applied your local edit.' : 'Kept latest cloud version.',
        'info'
      );
    },
    [conflicts, saveCustomer, saveSupplier, saveEntry, notify]
  );

  const restoreTrashItem = useCallback(
    async (trashId: string) => {
      const item = trash.find((t) => t.id === trashId);
      if (!item) return;
      const uid = activeUid || 'local';

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(item.payloadJson) as Record<string, unknown>;
      } catch {
        notify('Could not read saved trash snapshot.', 'error');
        return;
      }

      if (parsed.truncated) {
        notify('This snapshot was too large to restore automatically.', 'error');
        return;
      }

      if (item.itemType === 'customer' || item.itemType === 'supplier') {
        const party = parsed.party as Customer | Supplier | undefined;
        const linked = Array.isArray(parsed.entries) ? (parsed.entries as LedgerEntry[]) : [];
        if (!party || !party.id || !party.name) {
          notify('Saved account details are missing.', 'error');
          return;
        }

        if (user) {
          try {
            if (item.itemType === 'customer') {
              const c = party as Customer;
              const prev = customers.find((x) => x.id === c.id);
              const ref = doc(db, `users/${uid}/customers`, c.id);
              const fields = {
                name: String(c.name || '').trim().slice(0, LIMITS.name),
                phone: String(c.phone || '').trim().slice(0, LIMITS.phone),
                cnic: String(c.cnic || '').trim().slice(0, LIMITS.cnic),
                address: String(c.address || '').trim().slice(0, LIMITS.address),
                notes: String(c.notes || '').trim().slice(0, LIMITS.note),
                isInactive: Boolean(c.isInactive),
                ...(typeof c.openingBalance === 'number' && Number.isFinite(c.openingBalance)
                  ? { openingBalance: roundCurrency2(c.openingBalance) }
                  : {}),
                version: prev ? safeNextVersion(prev.version) : c.version ?? 1,
                clientUpdatedAt: Date.now(),
                updatedAt: serverTimestamp(),
              };
              if (prev) {
                await updateDoc(ref, fields);
              } else {
                await setDoc(ref, { ownerId: uid, ...fields, createdAt: serverTimestamp() });
              }
            } else {
              const s = party as Supplier;
              const prev = suppliers.find((x) => x.id === s.id);
              const ref = doc(db, `users/${uid}/suppliers`, s.id);
              const fields = {
                name: String(s.name || '').trim().slice(0, LIMITS.name),
                phone: String(s.phone || '').trim().slice(0, LIMITS.phone),
                company: String(s.company || '').trim().slice(0, LIMITS.company),
                notes: String(s.notes || '').trim().slice(0, LIMITS.note),
                isInactive: Boolean(s.isInactive),
                ...(typeof s.openingBalance === 'number' && Number.isFinite(s.openingBalance)
                  ? { openingBalance: roundCurrency2(s.openingBalance) }
                  : {}),
                version: prev ? safeNextVersion(prev.version) : s.version ?? 1,
                clientUpdatedAt: Date.now(),
                updatedAt: serverTimestamp(),
              };
              if (prev) {
                await updateDoc(ref, fields);
              } else {
                await setDoc(ref, { ownerId: uid, ...fields, createdAt: serverTimestamp() });
              }
            }

            const existingEntryMap = new Map(entries.map((e) => [e.id, e]));
            for (const chunk of chunkArray(linked, BATCH_CHUNK_SIZE)) {
              const batch = writeBatch(db);
              for (const en of chunk) {
                const prev = existingEntryMap.get(en.id);
                const ref = doc(db, `users/${uid}/entries`, en.id);
                const fields = {
                  entryType: en.entryType,
                  amount: roundCurrency2(Number(en.amount)),
                  items: sanitizeItems(en.items || []),
                  note: String(en.note || '').trim().slice(0, LIMITS.note),
                  entryDate: en.entryDate || todayIsoDate(),
                  version: prev ? safeNextVersion(prev.version) : en.version ?? 1,
                  clientUpdatedAt: Date.now(),
                  updatedAt: serverTimestamp(),
                };
                if (prev) {
                  batch.update(ref, fields);
                } else {
                  batch.set(ref, {
                    ownerId: uid,
                    partyType: en.partyType,
                    partyId: en.partyId,
                    ...fields,
                    createdAt: serverTimestamp(),
                  });
                }
              }
              await batch.commit();
            }

            await deleteDoc(doc(db, `users/${uid}/trash`, trashId));
            const restoredEntries = linked.map((en) => ({ ...en, ownerId: uid }));
            setTrash((prev) => prev.filter((t) => t.id !== trashId));
            setEntries((prev) =>
              dedupeEntries(mergeUniqueById(prev, restoredEntries)).sort(compareEntriesDesc)
            );
            if (item.itemType === 'customer') {
              const restoredCust: Customer = { ...(party as Customer), ownerId: uid };
              setCustomers((prev) => sortByNameAsc(mergeUniqueById(prev, [restoredCust])));
            } else {
              const restoredSupp: Supplier = { ...(party as Supplier), ownerId: uid };
              setSuppliers((prev) => sortByNameAsc(mergeUniqueById(prev, [restoredSupp])));
            }
          } catch (err) {
            handleFirestoreError(err, OperationType.WRITE, `users/${uid}/trash/${trashId}`);
          }
        } else {
          const nextTrash = trash.filter((t) => t.id !== trashId);
          const restoredEntries = linked.map((en) => ({ ...en, ownerId: uid }));
          const nextEntries = sortByDateDesc([
            ...entries.filter((e) => !restoredEntries.some((re) => re.id === e.id)),
            ...restoredEntries,
          ]);
          if (item.itemType === 'customer') {
            const restoredCust: Customer = { ...(party as Customer), ownerId: uid };
            const nextCustomers = sortByNameAsc([
              ...customers.filter((c) => c.id !== restoredCust.id),
              restoredCust,
            ]);
            setCustomers(nextCustomers);
            setEntries(nextEntries);
            setTrash(nextTrash);
            saveOfflineAccountState({ customers: nextCustomers, entries: nextEntries, trash: nextTrash });
          } else {
            const restoredSupp: Supplier = { ...(party as Supplier), ownerId: uid };
            const nextSuppliers = sortByNameAsc([
              ...suppliers.filter((s) => s.id !== restoredSupp.id),
              restoredSupp,
            ]);
            setSuppliers(nextSuppliers);
            setEntries(nextEntries);
            setTrash(nextTrash);
            saveOfflineAccountState({ suppliers: nextSuppliers, entries: nextEntries, trash: nextTrash });
          }
        }
        notify(
          `Restored ${item.title}${linked.length > 0 ? ` with ${linked.length} ${linked.length === 1 ? 'entry' : 'entries'}` : ''}.`,
          'success'
        );
        return;
      }

      if (item.itemType === 'entry') {
        const entry = parsed.entry as LedgerEntry | undefined;
        if (!entry || !entry.id || !entry.partyId) {
          notify('Saved entry details are missing.', 'error');
          return;
        }
        const parentExists =
          entry.partyType === 'customer'
            ? customers.some((c) => c.id === entry.partyId)
            : suppliers.some((s) => s.id === entry.partyId);
        if (!parentExists) {
          notify(
            `Restore the ${entry.partyType} account from Trash box first before restoring this entry.`,
            'error'
          );
          return;
        }

        if (user) {
          try {
            const prev = entries.find((e) => e.id === entry.id);
            const ref = doc(db, `users/${uid}/entries`, entry.id);
            const fields = {
              entryType: entry.entryType,
              amount: roundCurrency2(Number(entry.amount)),
              items: sanitizeItems(entry.items || []),
              note: String(entry.note || '').trim().slice(0, LIMITS.note),
              entryDate: entry.entryDate || todayIsoDate(),
              version: prev ? safeNextVersion(prev.version) : entry.version ?? 1,
              clientUpdatedAt: Date.now(),
              updatedAt: serverTimestamp(),
            };
            if (prev) {
              await updateDoc(ref, fields);
            } else {
              await setDoc(ref, {
                ownerId: uid,
                partyType: entry.partyType,
                partyId: entry.partyId,
                ...fields,
                createdAt: serverTimestamp(),
              });
            }
            await deleteDoc(doc(db, `users/${uid}/trash`, trashId));
            const restored: LedgerEntry = { ...entry, ownerId: uid };
            setTrash((prev) => prev.filter((t) => t.id !== trashId));
            setEntries((prev) =>
              dedupeEntries(mergeUniqueById(prev, [restored])).sort(compareEntriesDesc)
            );
          } catch (err) {
            handleFirestoreError(err, OperationType.WRITE, `users/${uid}/trash/${trashId}`);
          }
        } else {
          const restored: LedgerEntry = { ...entry, ownerId: uid };
          const nextEntries = sortByDateDesc([
            restored,
            ...entries.filter((e) => e.id !== restored.id),
          ]);
          const nextTrash = trash.filter((t) => t.id !== trashId);
          setEntries(nextEntries);
          setTrash(nextTrash);
          saveOfflineAccountState({ entries: nextEntries, trash: nextTrash });
        }
        notify('Entry restored.', 'success');
        return;
      }

      if (item.itemType === 'expense') {
        const expense = parsed.expense as Expense | undefined;
        if (!expense || !expense.id || !expense.title) {
          notify('Saved expense details are missing.', 'error');
          return;
        }

        if (user) {
          try {
            const prev = expenses.find((ex) => ex.id === expense.id);
            const ref = doc(db, `users/${uid}/expenses`, expense.id);
            const fields = {
              title: String(expense.title || '').trim().slice(0, LIMITS.title),
              category: expense.category,
              amount: roundCurrency2(Number(expense.amount)),
              note: String(expense.note || '').trim().slice(0, LIMITS.note),
              expenseDate: expense.expenseDate || todayIsoDate(),
              version: prev ? safeNextVersion(prev.version) : expense.version ?? 1,
              clientUpdatedAt: Date.now(),
              updatedAt: serverTimestamp(),
            };
            if (prev) {
              await updateDoc(ref, fields);
            } else {
              await setDoc(ref, { ownerId: uid, ...fields, createdAt: serverTimestamp() });
            }
            await deleteDoc(doc(db, `users/${uid}/trash`, trashId));
          } catch (err) {
            handleFirestoreError(err, OperationType.WRITE, `users/${uid}/trash/${trashId}`);
          }
        } else {
          const restored: Expense = { ...expense, ownerId: uid };
          const nextExpenses = sortByDateDesc([
            restored,
            ...expenses.filter((ex) => ex.id !== restored.id),
          ]);
          const nextTrash = trash.filter((t) => t.id !== trashId);
          setExpenses(nextExpenses);
          setTrash(nextTrash);
          saveOfflineAccountState({ expenses: nextExpenses, trash: nextTrash });
        }
        notify('Expense restored.', 'success');
      }
    },
    [user, trash, customers, suppliers, entries, expenses, saveOfflineAccountState, notify]
  );

  const deleteTrashItemPermanently = useCallback(
    (trashId: string) => {
      if (user) {
        const uid = user.uid;
        void deleteDoc(doc(db, `users/${uid}/trash`, trashId)).catch((err) =>
          handleFirestoreError(err, OperationType.DELETE, `users/${uid}/trash/${trashId}`)
        );
        setTrash((prev) => prev.filter((t) => t.id !== trashId));
      } else {
        const nextTrash = trash.filter((t) => t.id !== trashId);
        setTrash(nextTrash);
        saveOfflineAccountState({ trash: nextTrash });
      }
      notify('Permanently deleted from Trash box.', 'info');
    },
    [user, trash, saveOfflineAccountState, notify]
  );

  const emptyTrash = useCallback(() => {
    if (trash.length === 0) return;
    if (user) {
      const uid = user.uid;
      for (const chunk of chunkArray(trash, BATCH_CHUNK_SIZE)) {
        const batch = writeBatch(db);
        for (const item of chunk) {
          batch.delete(doc(db, `users/${uid}/trash`, item.id));
        }
        void batch.commit().catch((err) =>
          handleFirestoreError(err, OperationType.DELETE, `users/${uid}/trash`)
        );
      }
      setTrash([]);
    } else {
      setTrash([]);
      saveOfflineAccountState({ trash: [] });
    }
    notify('Trash box emptied permanently.', 'info');
  }, [user, trash, saveOfflineAccountState, notify]);

  const importBackupData = useCallback(
    async (
      backup: KhataBackup,
      options?: { mode?: 'merge' | 'restore'; skippedRecords?: string[] }
    ): Promise<BackupImportReport> => {
      const mode = options?.mode ?? 'merge';
      const skippedRecords = options?.skippedRecords ?? [];
      const uid = activeUid || 'local';

      const existingCustMap = new Map(customers.map((c) => [c.id, c]));
      const existingSuppMap = new Map(suppliers.map((s) => [s.id, s]));
      const existingEntMap = new Map(entries.map((e) => [e.id, e]));
      const existingExpMap = new Map(expenses.map((ex) => [ex.id, ex]));
      const existingTrashMap = new Map(trash.map((t) => [t.id, t]));

      // In Full Restore mode, move every active record NOT in the backup into Trash Box first!
      const extraTrashItems: TrashItem[] = [];
      const deleteRefs: Array<{ collectionName: 'customers' | 'suppliers' | 'entries' | 'expenses'; id: string }> = [];
      const today = todayIsoDate();

      if (mode === 'restore') {
        const incomingCustIds = new Set(backup.customers.map((c) => c.id));
        const incomingSuppIds = new Set(backup.suppliers.map((s) => s.id));
        const incomingEntIds = new Set(backup.entries.map((e) => e.id));
        const incomingExpIds = new Set(backup.expenses.map((ex) => ex.id));
        const alreadyTrashedEntryIds = new Set<string>();

        for (const c of customers) {
          if (incomingCustIds.has(c.id)) continue;
          const linked = entries.filter((e) => e.partyType === 'customer' && e.partyId === c.id);
          for (const en of linked) alreadyTrashedEntryIds.add(en.id);
          extraTrashItems.push({
            id: generateSafeId('trash'),
            ownerId: uid,
            itemType: 'customer',
            itemId: c.id,
            title: c.name.slice(0, LIMITS.title),
            subtitle: `Moved by full restore · ${linked.length} entries`.slice(0, 200),
            amount: calculatePartyBalance(entries, 'customer', c.id, c.openingBalance ?? 0),
            entryCount: linked.length,
            deletedDate: today,
            payloadJson: buildSafeTrashPayload({
              party: stripUndefinedForCloud({ ...c, createdAt: undefined, updatedAt: undefined }),
              entries: linked.map((en) =>
                stripUndefinedForCloud({ ...en, createdAt: undefined, updatedAt: undefined })
              ),
            }),
          });
          deleteRefs.push({ collectionName: 'customers', id: c.id });
          for (const en of linked) deleteRefs.push({ collectionName: 'entries', id: en.id });
        }

        for (const s of suppliers) {
          if (incomingSuppIds.has(s.id)) continue;
          const linked = entries.filter((e) => e.partyType === 'supplier' && e.partyId === s.id);
          for (const en of linked) alreadyTrashedEntryIds.add(en.id);
          extraTrashItems.push({
            id: generateSafeId('trash'),
            ownerId: uid,
            itemType: 'supplier',
            itemId: s.id,
            title: s.name.slice(0, LIMITS.title),
            subtitle: `Moved by full restore · ${linked.length} entries`.slice(0, 200),
            amount: calculatePartyBalance(entries, 'supplier', s.id, s.openingBalance ?? 0),
            entryCount: linked.length,
            deletedDate: today,
            payloadJson: buildSafeTrashPayload({
              party: stripUndefinedForCloud({ ...s, createdAt: undefined, updatedAt: undefined }),
              entries: linked.map((en) =>
                stripUndefinedForCloud({ ...en, createdAt: undefined, updatedAt: undefined })
              ),
            }),
          });
          deleteRefs.push({ collectionName: 'suppliers', id: s.id });
          for (const en of linked) deleteRefs.push({ collectionName: 'entries', id: en.id });
        }

        for (const en of entries) {
          if (incomingEntIds.has(en.id) || alreadyTrashedEntryIds.has(en.id)) continue;
          extraTrashItems.push({
            id: generateSafeId('trash'),
            ownerId: uid,
            itemType: 'entry',
            itemId: en.id,
            title: `Entry ${formatPKR(en.amount)}`.slice(0, LIMITS.title),
            subtitle: `Moved by full restore · ${formatDisplayDate(en.entryDate)}`.slice(0, 200),
            amount: en.amount,
            entryCount: 1,
            deletedDate: today,
            payloadJson: buildSafeTrashPayload({
              entry: stripUndefinedForCloud({ ...en, createdAt: undefined, updatedAt: undefined }),
            }),
          });
          deleteRefs.push({ collectionName: 'entries', id: en.id });
        }

        for (const ex of expenses) {
          if (incomingExpIds.has(ex.id)) continue;
          extraTrashItems.push({
            id: generateSafeId('trash'),
            ownerId: uid,
            itemType: 'expense',
            itemId: ex.id,
            title: ex.title.slice(0, LIMITS.title),
            subtitle: `Moved by full restore · ${formatDisplayDate(ex.expenseDate)}`.slice(0, 200),
            amount: ex.amount,
            entryCount: 0,
            deletedDate: today,
            payloadJson: buildSafeTrashPayload({
              expense: stripUndefinedForCloud({ ...ex, createdAt: undefined, updatedAt: undefined }),
            }),
          });
          deleteRefs.push({ collectionName: 'expenses', id: ex.id });
        }
      }

      if (user) {
        setIsSyncing(true);
        try {
          // Safe order in restore mode: write extra trash items + incoming records first, then remove extras
          const mergedTrash = [...(backup.trash || []), ...extraTrashItems];
          const res = await commitDatasetToCloud(
            uid,
            { ...backup, trash: mergedTrash },
            {
              customers: existingCustMap,
              suppliers: existingSuppMap,
              entries: existingEntMap,
              expenses: existingExpMap,
              trash: existingTrashMap,
            }
          );

          if (mode === 'restore' && deleteRefs.length > 0 && res.failedRecords.length === 0) {
            for (const chunk of chunkArray(deleteRefs, BATCH_CHUNK_SIZE)) {
              const batch = writeBatch(db);
              for (const target of chunk) {
                batch.delete(doc(db, `users/${uid}/${target.collectionName}`, target.id));
              }
              try {
                if (isOnline) {
                  await batch.commit();
                } else {
                  void batch.commit().catch((err) =>
                    handleFirestoreError(err, OperationType.DELETE, `users/${uid}`)
                  );
                }
              } catch (err) {
                res.failedRecords.push(`Failed removing ${chunk.length} replaced record(s)`);
                handleFirestoreError(err, OperationType.DELETE, `users/${uid}`);
              }
            }
          }

          if (res.failedRecords.length === 0) {
            if (mode === 'restore') {
              setCustomers(sortByNameAsc(backup.customers.map((c) => ({ ...c, ownerId: uid }))));
              setSuppliers(sortByNameAsc(backup.suppliers.map((s) => ({ ...s, ownerId: uid }))));
              setEntries(
                dedupeEntries(backup.entries.map((e) => ({ ...e, ownerId: uid }))).sort(
                  compareEntriesDesc
                )
              );
              setTrash((prev) => sortByDateDesc(mergeUniqueById(prev, mergedTrash)));
            } else {
              mergeCloudRecords({
                customers: backup.customers.map((c) => ({ ...c, ownerId: uid })),
                suppliers: backup.suppliers.map((s) => ({ ...s, ownerId: uid })),
                entries: backup.entries.map((e) => ({ ...e, ownerId: uid })),
              });
              if (mergedTrash.length > 0) {
                setTrash((prev) => sortByDateDesc(mergeUniqueById(prev, mergedTrash)));
              }
            }
          }

          const report: BackupImportReport = {
            mode,
            ...res,
            movedToTrash: deleteRefs.length,
            skippedRecords,
          };
          notify(
            report.failedRecords.length === 0
              ? `Backup ${mode === 'restore' ? 'restored' : 'merged'}: +${report.customersAdded} customers, +${report.entriesAdded} entries${skippedRecords.length > 0 ? ` (${skippedRecords.length} skipped)` : ''}.`
              : `Import finished with ${report.failedRecords.length} failed record(s). Check report below.`,
            report.failedRecords.length === 0 ? 'success' : 'error'
          );
          return report;
        } finally {
          setIsSyncing(false);
        }
      }

      // Offline / local guest mode
      const nextCustMap = mode === 'restore' ? new Map<string, Customer>() : new Map(existingCustMap);
      let customersAdded = 0;
      let customersUpdated = 0;
      for (const c of backup.customers) {
        if (existingCustMap.has(c.id)) customersUpdated += 1;
        else customersAdded += 1;
        nextCustMap.set(c.id, { ...c, ownerId: uid });
      }

      const nextSuppMap = mode === 'restore' ? new Map<string, Supplier>() : new Map(existingSuppMap);
      let suppliersAdded = 0;
      let suppliersUpdated = 0;
      for (const s of backup.suppliers) {
        if (existingSuppMap.has(s.id)) suppliersUpdated += 1;
        else suppliersAdded += 1;
        nextSuppMap.set(s.id, { ...s, ownerId: uid });
      }

      const nextEntMap = mode === 'restore' ? new Map<string, LedgerEntry>() : new Map(existingEntMap);
      let entriesAdded = 0;
      let entriesUpdated = 0;
      for (const e of backup.entries) {
        if (existingEntMap.has(e.id)) entriesUpdated += 1;
        else entriesAdded += 1;
        nextEntMap.set(e.id, { ...e, ownerId: uid });
      }

      const nextExpMap = mode === 'restore' ? new Map<string, Expense>() : new Map(existingExpMap);
      let expensesAdded = 0;
      let expensesUpdated = 0;
      for (const ex of backup.expenses) {
        if (existingExpMap.has(ex.id)) expensesUpdated += 1;
        else expensesAdded += 1;
        nextExpMap.set(ex.id, { ...ex, ownerId: uid });
      }

      const nextTrashMap = new Map(existingTrashMap);
      let trashRestored = 0;
      for (const t of backup.trash || []) {
        if (!nextTrashMap.has(t.id)) {
          nextTrashMap.set(t.id, { ...t, ownerId: uid });
          trashRestored += 1;
        }
      }
      for (const t of extraTrashItems) {
        nextTrashMap.set(t.id, t);
      }

      const nextCustomers = sortByNameAsc(Array.from(nextCustMap.values()));
      const nextSuppliers = sortByNameAsc(Array.from(nextSuppMap.values()));
      const nextEntries = sortByDateDesc(Array.from(nextEntMap.values()));
      const nextExpenses = sortByDateDesc(Array.from(nextExpMap.values()));
      const nextTrash = sortByDateDesc(Array.from(nextTrashMap.values()));

      setCustomers(nextCustomers);
      setSuppliers(nextSuppliers);
      setEntries(nextEntries);
      setExpenses(nextExpenses);
      setTrash(nextTrash);
      if (backup.shopName) setShopName(backup.shopName);
      saveOfflineAccountState({
        shopName: backup.shopName || shopName,
        customers: nextCustomers,
        suppliers: nextSuppliers,
        entries: nextEntries,
        expenses: nextExpenses,
        trash: nextTrash,
        hasUnsyncedLocalData: true,
      });

      const report: BackupImportReport = {
        mode,
        customersAdded,
        customersUpdated,
        suppliersAdded,
        suppliersUpdated,
        entriesAdded,
        entriesUpdated,
        expensesAdded,
        expensesUpdated,
        trashRestored,
        movedToTrash: deleteRefs.length,
        skippedRecords,
        failedRecords: [],
      };
      notify(
        `Backup ${mode === 'restore' ? 'restored' : 'merged'} locally${skippedRecords.length > 0 ? ` (${skippedRecords.length} skipped)` : ''}.`,
        'success'
      );
      return report;
    },
    [
      user,
      isOnline,
      customers,
      suppliers,
      entries,
      expenses,
      trash,
      shopName,
      commitDatasetToCloud,
      saveOfflineAccountState,
      notify,
    ]
  );

  const loadDemoData = useCallback(async () => {
    const uid = activeUid || 'local';
    const demo = createDemoDataset(uid);
    if (user) {
      setIsSyncing(true);
      try {
        await commitDatasetToCloud(uid, demo);
        notify('Sample shop records loaded.', 'success');
      } finally {
        setIsSyncing(false);
      }
    } else {
      const nextCustomers = sortByNameAsc([...customers, ...demo.customers.filter((dc) => !customers.some((c) => c.id === dc.id))]);
      const nextSuppliers = sortByNameAsc([...suppliers, ...demo.suppliers.filter((ds) => !suppliers.some((s) => s.id === ds.id))]);
      const nextEntries = sortByDateDesc([...entries, ...demo.entries.filter((de) => !entries.some((e) => e.id === de.id))]);
      const nextExpenses = sortByDateDesc([...expenses, ...demo.expenses.filter((dx) => !expenses.some((ex) => ex.id === dx.id))]);
      setCustomers(nextCustomers);
      setSuppliers(nextSuppliers);
      setEntries(nextEntries);
      setExpenses(nextExpenses);
      saveOfflineAccountState({
        customers: nextCustomers,
        suppliers: nextSuppliers,
        entries: nextEntries,
        expenses: nextExpenses,
        hasUnsyncedLocalData: true,
      });
      notify('Sample shop records saved locally.', 'success');
    }
  }, [user, customers, suppliers, entries, expenses, commitDatasetToCloud, saveOfflineAccountState, notify]);

  const syncState: SyncState = useMemo(
    () => ({
      isOnline,
      mode: user ? 'cloud' : 'local',
      hasPendingWrites:
        pendingFlags.profile ||
        pendingFlags.customers ||
        pendingFlags.suppliers ||
        pendingFlags.entries ||
        pendingFlags.expenses ||
        pendingFlags.trash,
      isFromCache:
        cacheFlags.customers ||
        cacheFlags.suppliers ||
        cacheFlags.entries ||
        cacheFlags.expenses ||
        cacheFlags.trash,
      isSyncing,
      lastSyncedAt,
      pendingLocalCount,
      syncError,
      conflictCount: conflicts.length,
    }),
    [
      isOnline,
      user,
      pendingFlags,
      cacheFlags,
      isSyncing,
      lastSyncedAt,
      pendingLocalCount,
      syncError,
      conflicts.length,
    ]
  );

  return {
    authReady,
    user,
    activeUid,
    activeEmail,
    offlineSessionActive,
    isLocalPasswordOffline,
    offlinePasswordRecord,
    hasOfflinePassword: Boolean(offlinePasswordRecord),
    authorizedOfflineProfile: activeOfflineAuthorized,
    offlineProfile,
    pinLocked,
    reauthRequired,
    signedOutOfflineNotice,
    authError,
    toast,
    dismissToast: () => setToast(null),
    dataReady,
    shopName,
    ownerPhone,
    customers,
    suppliers,
    entries,
    trash,
    conflicts,
    storageHealth,
    syncState,
    handleSignInGoogle,
    handleContinueOfflineAuthorized,
    createOfflinePassword,
    unlockOfflineWithPassword,
    changeOfflinePassword,
    handleSignOut,
    unlockWithPin,
    enableOrChangePin,
    disablePin,
    handleManualSync,
    forceFullResync,
    mergeCloudRecords,
    lastSyncMode,
    updateShopProfile,
    saveCustomer,
    toggleCustomerInactive,
    deleteCustomer,
    saveSupplier,
    deleteSupplier,
    saveEntry,
    deleteEntry,
    resolveConflict,
    restoreTrashItem,
    deleteTrashItemPermanently,
    emptyTrash,
    importBackupData,
    loadDemoData,
    notify,
  };
}
