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
  idbDeletePendingItem,
  idbGetAuthMeta,
  idbLoadConflicts,
  idbLoadPendingQueue,
  idbLoadSnapshot,
  idbPutPendingItem,
  idbSaveConflict,
  idbSaveSnapshot,
  idbSetAuthMeta,
  requestPersistentStorage,
  type StorageHealth,
} from '../lib/indexedDbStore';
import {
  fetchCollectionCountsFromCloud,
  isMissingIndexError,
  type CloudCollectionCounts,
} from '../lib/firestoreQueries';
import {
  createDemoDataset,
  getUserMirrorKey,
} from '../lib/localStore';
import {
  canUnlockOfflineWithPin,
  canUseOfflineSession,
  classifyAuthError,
  clearLastActiveOfflineUid,
  createOrUpdateOnlineOfflineProfile,
  createPinVerifier,
  getLastActiveOfflineUid,
  isAuthorizedOwnerEmail,
  loadAllAuthorizedOfflineProfiles,
  loadOfflineProfile,
  PIN_PBKDF2_ITERATIONS,
  saveOfflineProfile,
  setLastActiveOfflineUid,
  UNAUTHORIZED_OWNER_MESSAGE,
  verifyPinWithLockout,
  type AuthorizedOfflineProfile,
} from '../lib/offlineAuth';
import type {
  BackupImportReport,
  Customer,
  Expense,
  KhataBackup,
  LedgerEntry,
  PartyType,
  PendingSyncCollection,
  PendingSyncItem,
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
import {
  buildPendingItemId,
  computeSyncPhase,
  mergePendingQueueItem,
  overlayPendingOnRecords,
  shouldReplaceLocalWithCloud,
  sortPendingItemsForUpload,
} from '../utils/syncQueue';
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
  lastDownloadAt?: string | null;
  lastUploadAt?: string | null;
  initialDownloadComplete?: boolean;
  cloudCounts?: CloudCollectionCounts;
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
  onProgress?: (fetchedCount: number) => void;
}): Promise<{
  items: T[];
  maxUpdatedMs: number;
  readsUsed: number;
  anyFromCache: boolean;
  complete: boolean;
}> {
  const { path, uid, mapDoc, isCancelled, onProgress } = params;
  const merged = new Map<string, T>();
  let afterDocId: string | null = null;
  let maxUpdatedMs = 0;
  let readsUsed = 0;
  let anyFromCache = false;
  let complete = true;

  while (true) {
    if (isCancelled()) {
      complete = false;
      break;
    }
    const constraints: QueryConstraint[] = [
      where('ownerId', '==', uid),
      orderBy(documentId()),
    ];
    if (afterDocId) {
      constraints.push(startAfter(afterDocId));
    }
    constraints.push(limit(PAGE_SIZE));

    const snap = await getDocs(query(collection(db, path), ...constraints));
    if (snap.metadata.fromCache) {
      anyFromCache = true;
    }
    readsUsed += Math.max(1, snap.size);
    for (const d of snap.docs) {
      const data = d.data();
      const mapped = mapDoc(d.id, data, uid);
      merged.set(mapped.id, mapped);
      const ms = extractTimestampMs(data.updatedAt);
      if (ms > maxUpdatedMs) maxUpdatedMs = ms;
    }
    onProgress?.(merged.size);

    if (snap.docs.length < PAGE_SIZE) break;
    afterDocId = snap.docs[snap.docs.length - 1].id;
  }

  return { items: Array.from(merged.values()), maxUpdatedMs, readsUsed, anyFromCache, complete };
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
  const [lastDownloadAt, setLastDownloadAt] = useState<string | null>(null);
  const [lastUploadAt, setLastUploadAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingLocalCount, setPendingLocalCount] = useState(0);
  const [pendingQueue, setPendingQueue] = useState<PendingSyncItem[]>([]);
  const [confirmedCloudSync, setConfirmedCloudSync] = useState(false);
  const [cloudCounts, setCloudCounts] = useState<CloudCollectionCounts>({
    customers: null,
    suppliers: null,
    entries: null,
  });
  const [syncEpoch, setSyncEpoch] = useState(0);
  const [lastSyncMode, setLastSyncMode] = useState<'delta' | 'full' | 'cache' | null>(null);
  const [initialDownloadComplete, setInitialDownloadComplete] = useState(false);
  const [downloadProgressLabel, setDownloadProgressLabel] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const profileExistsRef = useRef(false);
  const prevActiveUidRef = useRef<string | null>(null);
  const skipMirrorSaveForUidRef = useRef<string | null>(null);
  const explicitSignOutRef = useRef(false);
  const forceFullSyncRef = useRef(false);
  const mirrorSaveTimerRef = useRef<number | null>(null);
  const pendingQueueRef = useRef<PendingSyncItem[]>([]);
  const flushInFlightRef = useRef(false);
  const prevOnlineRef = useRef<boolean>(isOnline);
  const latestMirrorRef = useRef<{
    uid: string;
    shopName: string;
    ownerPhone: string;
    customers: Customer[];
    suppliers: Supplier[];
    entries: LedgerEntry[];
    expenses: Expense[];
    trash: TrashItem[];
    hasUnsynced: boolean;
  } | null>(null);

  const getSnapshotKeyForUid = useCallback((uid: string) => getUserMirrorKey(uid), []);

  // ONE Google account UID, ONE shop register (both online and offline)
  const canOpenOfflineProfile =
    canUseOfflineSession(offlineProfile) || canUnlockOfflineWithPin(offlineProfile);
  const activeUid =
    user?.uid ?? (offlineSessionActive && canOpenOfflineProfile && offlineProfile ? offlineProfile.uid : null);
  const activeEmail =
    user?.email ??
    (offlineSessionActive && canOpenOfflineProfile && offlineProfile ? offlineProfile.email : null);
  const activeOfflineAuthorized = canOpenOfflineProfile && offlineProfile ? offlineProfile : null;

  // Enforce the Google account's offline PIN whenever offline or reopening via offline unlock
  const pinLocked = Boolean(
    activeUid &&
      (!isOnline || offlineSessionActive) &&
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
    setLastDownloadAt(null);
    setLastUploadAt(null);
    setSyncError(null);
    setPendingLocalCount(0);
    setPendingQueue([]);
    pendingQueueRef.current = [];
    setConfirmedCloudSync(false);
    setCloudCounts({ customers: null, suppliers: null, entries: null });
    setInitialDownloadComplete(false);
    setDownloadProgressLabel(null);
    latestMirrorRef.current = null;
    skipMirrorSaveForUidRef.current = null;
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

  // Startup connection check (no-op) + persistent storage request
  useEffect(() => {
    void testConnection();
    void requestPersistentStorage().then((health) => setStorageHealth(health));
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

          // Single-owner restriction: reject any other Google account without creating a workspace
          if (!isAuthorizedOwnerEmail(currentUser.email)) {
            await signOut(auth).catch(() => {});
            if (!active) return;
            setUser(null);
            setOfflineSessionActive(false);
            setPinUnlockedUid(null);
            setReauthRequired(false);
            setAuthError(UNAUTHORIZED_OWNER_MESSAGE);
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

        // No live Firebase user — check if a previously verified account exists on this device
        setUser(null);
        const lastUid = await getLastActiveOfflineUid();
        let storedProfile = lastUid ? await loadOfflineProfile(lastUid) : null;
        if (!storedProfile) {
          const allProfiles = await loadAllAuthorizedOfflineProfiles();
          storedProfile =
            allProfiles.find((p) => canUseOfflineSession(p) || canUnlockOfflineWithPin(p)) ??
            allProfiles[0] ??
            null;
        }
        if (!active) return;

        const wasLoggedOut = Boolean(storedProfile?.loggedOutAt);
        if (canUseOfflineSession(storedProfile) && !explicitSignOutRef.current) {
          setOfflineProfile(storedProfile);
          if (!navigator.onLine) {
            setOfflineSessionActive(true);
          } else {
            setOfflineSessionActive(false);
          }
          setSignedOutOfflineNotice(false);
        } else if (canUnlockOfflineWithPin(storedProfile)) {
          // Even after explicit sign-out, allow the owner to unlock offline using their 4-digit PIN
          setOfflineProfile(storedProfile);
          if (!navigator.onLine && !explicitSignOutRef.current) {
            setOfflineSessionActive(true);
            setPinUnlockedUid(null);
          } else {
            setOfflineSessionActive(false);
          }
          setSignedOutOfflineNotice(false);
        } else {
          setOfflineProfile(storedProfile);
          setOfflineSessionActive(false);
          setSignedOutOfflineNotice(wasLoggedOut);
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

  // Keep count of pending offline changes for the ACTIVE Google account using the durable pending_sync queue
  const refreshAccountPendingCount = useCallback(async (uid: string | null) => {
    if (!uid) {
      setPendingLocalCount(0);
      return 0;
    }
    const queue = await idbLoadPendingQueue(uid);
    pendingQueueRef.current = queue;
    setPendingQueue(queue);
    setPendingLocalCount(queue.length);
    return queue.length;
  }, []);

  // Hydrate offline Google account snapshot + pending_sync queue + last-known sync cursor/counts
  useEffect(() => {
    if (!authReady || user || !offlineSessionActive || !activeUid) return;
    const uid = activeUid;
    let cancelled = false;
    void Promise.all([
      idbLoadSnapshot(getSnapshotKeyForUid(uid)),
      idbLoadPendingQueue(uid),
      idbGetAuthMeta<SyncCursorMeta>(getSyncCursorKey(uid)),
    ]).then(([snap, queuedItems, storedCursor]) => {
      if (cancelled) return;
      pendingQueueRef.current = queuedItems;
      setPendingQueue(queuedItems);
      setPendingLocalCount(queuedItems.length);
      setShopName(snap.shopName);
      setOwnerPhone(snap.ownerPhone);
      setCustomers(sortByNameAsc(overlayPendingOnRecords(snap.customers, queuedItems, 'customers', toPlainCustomer)));
      setSuppliers(sortByNameAsc(overlayPendingOnRecords(snap.suppliers, queuedItems, 'suppliers', toPlainSupplier)));
      setEntries(
        dedupeEntries(
          overlayPendingOnRecords(snap.entries, queuedItems, 'entries', toPlainEntry)
        ).sort(compareEntriesDesc)
      );
      setExpenses(sortByDateDesc(snap.expenses));
      setTrash(sortByDateDesc(overlayPendingOnRecords(snap.trash || [], queuedItems, 'trash', toPlainTrashItem)));
      setLastSyncedAt(snap.savedAt);
      setLastDownloadAt(storedCursor?.lastDownloadAt ?? null);
      setLastUploadAt(storedCursor?.lastUploadAt ?? null);
      setInitialDownloadComplete(Boolean(storedCursor?.initialDownloadComplete));
      if (storedCursor?.cloudCounts) {
        setCloudCounts(storedCursor.cloudCounts);
      }
      setLastSyncMode('cache');
      setDataReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [authReady, user, offlineSessionActive, activeUid, getSnapshotKeyForUid]);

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

  // Cloud mode: mirror dataset into this account's IndexedDB mirror immediately for typical
  // datasets (short 250ms coalesce only when >5,000 entries) AND flush on pagehide /
  // visibilitychange / unmount so newly added or downloaded customers are NEVER dropped.
  useEffect(() => {
    if (!user || !dataReady) return;
    const uid = user.uid;
    const anyPending =
      pendingQueueRef.current.length > 0 ||
      pendingFlags.profile ||
      pendingFlags.customers ||
      pendingFlags.suppliers ||
      pendingFlags.entries ||
      pendingFlags.expenses ||
      pendingFlags.trash;

    latestMirrorRef.current = {
      uid,
      shopName,
      ownerPhone,
      customers,
      suppliers,
      entries,
      expenses,
      trash,
      hasUnsynced: anyPending,
    };

    const flushSnapshotNow = () => {
      const payload = latestMirrorRef.current;
      if (!payload || payload.uid !== uid) return;
      void idbSaveSnapshot(getUserMirrorKey(uid), {
        shopName: payload.shopName,
        ownerPhone: payload.ownerPhone,
        customers: payload.customers,
        suppliers: payload.suppliers,
        entries: payload.entries,
        expenses: payload.expenses,
        trash: payload.trash,
        savedAt: new Date().toISOString(),
        hasUnsyncedLocalData: payload.hasUnsynced,
      });
    };

    if (mirrorSaveTimerRef.current) {
      window.clearTimeout(mirrorSaveTimerRef.current);
      mirrorSaveTimerRef.current = null;
    }

    if (entries.length <= 5000) {
      flushSnapshotNow();
    } else {
      mirrorSaveTimerRef.current = window.setTimeout(flushSnapshotNow, 250);
    }

    const onPageHide = () => flushSnapshotNow();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushSnapshotNow();
    };
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (mirrorSaveTimerRef.current) {
        window.clearTimeout(mirrorSaveTimerRef.current);
        mirrorSaveTimerRef.current = null;
      }
      flushSnapshotNow();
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
    pendingQueue,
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

      // 1. Hydrate immediately from IndexedDB + load durable pending queue (0 Firestore reads)
      const [mirror, storedCursor, queuedItems] = await Promise.all([
        idbLoadSnapshot(getUserMirrorKey(uid)),
        idbGetAuthMeta<SyncCursorMeta>(getSyncCursorKey(uid)),
        idbLoadPendingQueue(uid),
      ]);
      if (cancelled) return;

      pendingQueueRef.current = queuedItems;
      setPendingQueue(queuedItems);
      setPendingLocalCount(queuedItems.length);
      if (storedCursor?.lastDownloadAt) setLastDownloadAt(storedCursor.lastDownloadAt);
      if (storedCursor?.lastUploadAt) setLastUploadAt(storedCursor.lastUploadAt);
      setInitialDownloadComplete(Boolean(storedCursor?.initialDownloadComplete));
      if (storedCursor?.cloudCounts) setCloudCounts(storedCursor.cloudCounts);

      const overlayAll = (
        cList: Customer[],
        sList: Supplier[],
        eList: LedgerEntry[],
        tList: TrashItem[],
        queue: PendingSyncItem[]
      ) => ({
        customers: sortByNameAsc(overlayPendingOnRecords(cList, queue, 'customers', toPlainCustomer)),
        suppliers: sortByNameAsc(overlayPendingOnRecords(sList, queue, 'suppliers', toPlainSupplier)),
        entries: dedupeEntries(
          overlayPendingOnRecords(eList, queue, 'entries', toPlainEntry)
        ).sort(compareEntriesDesc),
        trash: sortByDateDesc(overlayPendingOnRecords(tList, queue, 'trash', toPlainTrashItem)),
      });

      const localOverlaid = overlayAll(
        mirror.customers,
        mirror.suppliers,
        mirror.entries,
        mirror.trash || [],
        queuedItems
      );

      const hasLocalMirrorData =
        localOverlaid.customers.length > 0 ||
        localOverlaid.suppliers.length > 0 ||
        localOverlaid.entries.length > 0 ||
        mirror.expenses.length > 0 ||
        localOverlaid.trash.length > 0;

      if (hasLocalMirrorData) {
        setShopName(mirror.shopName);
        setOwnerPhone(mirror.ownerPhone);
        setCustomers(localOverlaid.customers);
        setSuppliers(localOverlaid.suppliers);
        setEntries(localOverlaid.entries);
        setExpenses(sortByDateDesc(mirror.expenses));
        setTrash(localOverlaid.trash);
        setLastSyncedAt(mirror.savedAt);
        setLastSyncMode('cache');
        setDataReady(true);
      }
      void refreshAccountPendingCount(uid);

      if (!navigator.onLine) {
        setConfirmedCloudSync(false);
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
        lastDownloadAt: storedCursor?.lastDownloadAt ?? null,
        lastUploadAt: storedCursor?.lastUploadAt ?? null,
        initialDownloadComplete: storedCursor?.initialDownloadComplete ?? false,
        cloudCounts: storedCursor?.cloudCounts,
      };
      let usedFullFallback = false;
      let missingIndexWarned = false;
      let anyCollectionFromCache = false;
      let allCollectionsComplete = true;

      setIsSyncing(true);
      setDownloadProgressLabel('Syncing customers, suppliers, and history...');
      try {
        const custPath = `users/${uid}/customers`;
        const suppPath = `users/${uid}/suppliers`;
        const entPath = `users/${uid}/entries`;
        const trashPath = `users/${uid}/trash`;

        const syncOne = async <T extends { id: string; updatedAt?: unknown }>(
          label: string,
          path: string,
          sinceMs: number,
          mapDoc: (id: string, data: DocumentData, uid: string) => T
        ): Promise<{
          items: T[];
          maxUpdatedMs: number;
          wasFull: boolean;
          anyFromCache: boolean;
          complete: boolean;
        }> => {
          if (canUseDelta && sinceMs > 0) {
            try {
              const delta = await fetchDeltaDocsSince({ path, uid, sinceMs, mapDoc });
              return {
                items: delta.items,
                maxUpdatedMs: delta.maxUpdatedMs,
                wasFull: false,
                anyFromCache: false,
                complete: true,
              };
            } catch (err) {
              if (isMissingIndexError(err)) {
                missingIndexWarned = true;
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
            onProgress: (count) => {
              if (!cancelled && count > 0) {
                setDownloadProgressLabel(`Downloading ${label} (${count.toLocaleString('en-PK')} saved locally)...`);
              }
            },
          });
          usedFullFallback = true;
          if (full.anyFromCache) anyCollectionFromCache = true;
          if (!full.complete) allCollectionsComplete = false;
          return {
            items: full.items,
            maxUpdatedMs: full.maxUpdatedMs || syncStartMs,
            wasFull: true,
            anyFromCache: full.anyFromCache,
            complete: full.complete,
          };
        };

        const [custRes, suppRes, entRes, trashRes, serverCounts] = await Promise.all([
          syncOne('customers', custPath, nextCursor.customersSyncMs, toPlainCustomer),
          syncOne('suppliers', suppPath, nextCursor.suppliersSyncMs, toPlainSupplier),
          syncOne('entries', entPath, nextCursor.entriesSyncMs, toPlainEntry),
          syncOne('trash', trashPath, nextCursor.trashSyncMs, toPlainTrashItem),
          fetchCollectionCountsFromCloud(uid),
        ]);
        if (cancelled) return;

        setCloudCounts(serverCounts);
        nextCursor.cloudCounts = serverCounts;
        const latestQueue = pendingQueueRef.current;

        // Safe merge: NEVER wipe valid local IndexedDB records with an empty/cache-only response!
        const nextCustomersBase = shouldReplaceLocalWithCloud({
          wasFull: custRes.wasFull,
          anyFromCache: custRes.anyFromCache,
          cloudCount: custRes.items.length,
          localCount: localOverlaid.customers.length,
        })
          ? custRes.items
          : mergeUniqueById(localOverlaid.customers, custRes.items);

        const nextSuppliersBase = shouldReplaceLocalWithCloud({
          wasFull: suppRes.wasFull,
          anyFromCache: suppRes.anyFromCache,
          cloudCount: suppRes.items.length,
          localCount: localOverlaid.suppliers.length,
        })
          ? suppRes.items
          : mergeUniqueById(localOverlaid.suppliers, suppRes.items);

        const nextEntriesBase = shouldReplaceLocalWithCloud({
          wasFull: entRes.wasFull,
          anyFromCache: entRes.anyFromCache,
          cloudCount: entRes.items.length,
          localCount: localOverlaid.entries.length,
        })
          ? entRes.items
          : mergeUniqueById(localOverlaid.entries, entRes.items);

        const nextTrashBase = shouldReplaceLocalWithCloud({
          wasFull: trashRes.wasFull,
          anyFromCache: trashRes.anyFromCache,
          cloudCount: trashRes.items.length,
          localCount: localOverlaid.trash.length,
        })
          ? trashRes.items
          : mergeUniqueById(localOverlaid.trash, trashRes.items);

        // Apply pending local edits/creates/deletes on top of downloaded cloud records
        const finalMerged = overlayAll(
          nextCustomersBase,
          nextSuppliersBase,
          nextEntriesBase,
          nextTrashBase,
          latestQueue
        );

        // If delta trash items arrived from another device, remove those IDs unless locally re-queued
        const pendingCustIds = new Set(
          latestQueue.filter((q) => q.collection === 'customers').map((q) => q.recordId)
        );
        const pendingSuppIds = new Set(
          latestQueue.filter((q) => q.collection === 'suppliers').map((q) => q.recordId)
        );
        const pendingEntIds = new Set(
          latestQueue.filter((q) => q.collection === 'entries').map((q) => q.recordId)
        );

        if (!trashRes.wasFull && trashRes.items.length > 0) {
          const trashedC = new Set<string>();
          const trashedS = new Set<string>();
          const trashedE = new Set<string>();
          for (const t of trashRes.items) {
            if (t.itemType === 'customer' && t.itemId && !pendingCustIds.has(t.itemId)) trashedC.add(t.itemId);
            else if (t.itemType === 'supplier' && t.itemId && !pendingSuppIds.has(t.itemId)) trashedS.add(t.itemId);
            else if (t.itemType === 'entry' && t.itemId && !pendingEntIds.has(t.itemId)) trashedE.add(t.itemId);
          }
          if (trashedC.size > 0) {
            finalMerged.customers = finalMerged.customers.filter((c) => !trashedC.has(c.id));
            finalMerged.entries = finalMerged.entries.filter(
              (e) => !(e.partyType === 'customer' && trashedC.has(e.partyId))
            );
          }
          if (trashedS.size > 0) {
            finalMerged.suppliers = finalMerged.suppliers.filter((s) => !trashedS.has(s.id));
            finalMerged.entries = finalMerged.entries.filter(
              (e) => !(e.partyType === 'supplier' && trashedS.has(e.partyId))
            );
          }
          if (trashedE.size > 0) {
            finalMerged.entries = finalMerged.entries.filter((e) => !trashedE.has(e.id));
          }
        }

        setCustomers(finalMerged.customers);
        setSuppliers(finalMerged.suppliers);
        setEntries(finalMerged.entries);
        setTrash(finalMerged.trash);

        const nowIso = new Date().toISOString();

        // Persist downloaded cloud records IMMEDIATELY to IndexedDB before proceeding
        await idbSaveSnapshot(getUserMirrorKey(uid), {
          shopName: latestMirrorRef.current?.shopName ?? mirror.shopName,
          ownerPhone: latestMirrorRef.current?.ownerPhone ?? mirror.ownerPhone,
          customers: finalMerged.customers,
          suppliers: finalMerged.suppliers,
          entries: finalMerged.entries,
          expenses: mirror.expenses,
          trash: finalMerged.trash,
          savedAt: nowIso,
          hasUnsyncedLocalData: latestQueue.length > 0,
        });
        if (cancelled) return;

        // Only advance delta sync cursors & mark initial download complete on a FULL genuine server response
        if (!anyCollectionFromCache && allCollectionsComplete) {
          nextCursor.customersSyncMs = Math.max(custRes.maxUpdatedMs, syncStartMs);
          nextCursor.suppliersSyncMs = Math.max(suppRes.maxUpdatedMs, syncStartMs);
          nextCursor.entriesSyncMs = Math.max(entRes.maxUpdatedMs, syncStartMs);
          nextCursor.trashSyncMs = Math.max(trashRes.maxUpdatedMs, syncStartMs);
          nextCursor.lastDownloadAt = nowIso;
          nextCursor.initialDownloadComplete = true;
          await idbSetAuthMeta(getSyncCursorKey(uid), nextCursor);
          setLastDownloadAt(nowIso);
          setInitialDownloadComplete(true);
          setConfirmedCloudSync(latestQueue.length === 0);
        } else {
          await idbSetAuthMeta(getSyncCursorKey(uid), nextCursor);
          setConfirmedCloudSync(false);
        }
        setDownloadProgressLabel(null);
        if (cancelled) return;

        setLastSyncMode(anyCollectionFromCache ? 'cache' : usedFullFallback ? 'full' : 'delta');
        setCacheFlags({
          customers: custRes.anyFromCache,
          suppliers: suppRes.anyFromCache,
          entries: entRes.anyFromCache,
          expenses: false,
          trash: trashRes.anyFromCache,
        });
        if (!anyCollectionFromCache) {
          setLastSyncedAt(nowIso);
        }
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
          cursorField: keyof Pick<SyncCursorMeta, 'customersSyncMs' | 'suppliersSyncMs' | 'entriesSyncMs' | 'trashSyncMs'>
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
                const updatedIso = new Date().toISOString();
                nextCursor.lastDownloadAt = updatedIso;
                void idbSetAuthMeta(getSyncCursorKey(uid), { ...nextCursor });
                setLastDownloadAt(updatedIso);
                void fetchCollectionCountsFromCloud(uid).then((counts) => {
                  if (!cancelled) setCloudCounts(counts);
                });
              },
              onMeta: ({ hasPendingWrites, fromCache }) => {
                setPendingFlags((prev) => ({ ...prev, [key]: hasPendingWrites }));
                setCacheFlags((prev) => ({ ...prev, [key]: fromCache }));
                if (!fromCache && !hasPendingWrites) {
                  setLastSyncedAt(new Date().toISOString());
                  setConfirmedCloudSync(pendingQueueRef.current.length === 0);
                }
              },
              onError: (err) => {
                if (cancelled) return;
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
          (items) =>
            setCustomers((prev) =>
              sortByNameAsc(
                overlayPendingOnRecords(
                  mergeUniqueById(prev, items),
                  pendingQueueRef.current,
                  'customers',
                  toPlainCustomer
                )
              )
            ),
          'customersSyncMs'
        );
        attachLive(
          suppPath,
          'suppliers',
          toPlainSupplier,
          (items) =>
            setSuppliers((prev) =>
              sortByNameAsc(
                overlayPendingOnRecords(
                  mergeUniqueById(prev, items),
                  pendingQueueRef.current,
                  'suppliers',
                  toPlainSupplier
                )
              )
            ),
          'suppliersSyncMs'
        );
        attachLive(
          entPath,
          'entries',
          toPlainEntry,
          (items) =>
            setEntries((prev) =>
              dedupeEntries(
                overlayPendingOnRecords(
                  mergeUniqueById(prev, items),
                  pendingQueueRef.current,
                  'entries',
                  toPlainEntry
                )
              ).sort(compareEntriesDesc)
            ),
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
        setConfirmedCloudSync(false);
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

  // Merge records fetched directly by server-side search/pagination into state AND immediately
  // persist them to IndexedDB so paginated historical pages stay available offline.
  const mergeCloudRecords = useCallback(
    (payload: {
      entries?: LedgerEntry[];
      customers?: Customer[];
      suppliers?: Supplier[];
    }) => {
      const targetUid = user?.uid ?? null;
      const nextCust =
        payload.customers && payload.customers.length > 0
          ? sortByNameAsc(mergeUniqueById(customers, payload.customers))
          : customers;
      const nextSupp =
        payload.suppliers && payload.suppliers.length > 0
          ? sortByNameAsc(mergeUniqueById(suppliers, payload.suppliers))
          : suppliers;
      const nextEnt =
        payload.entries && payload.entries.length > 0
          ? dedupeEntries(mergeUniqueById(entries, payload.entries)).sort(compareEntriesDesc)
          : entries;

      if (payload.customers && payload.customers.length > 0) setCustomers(nextCust);
      if (payload.suppliers && payload.suppliers.length > 0) setSuppliers(nextSupp);
      if (payload.entries && payload.entries.length > 0) setEntries(nextEnt);

      if (targetUid) {
        void idbSaveSnapshot(getUserMirrorKey(targetUid), {
          shopName,
          ownerPhone,
          customers: nextCust,
          suppliers: nextSupp,
          entries: nextEnt,
          expenses,
          trash,
          savedAt: new Date().toISOString(),
          hasUnsyncedLocalData: pendingQueueRef.current.length > 0,
        });
      }
    },
    [user?.uid, customers, suppliers, entries, expenses, trash, shopName, ownerPhone]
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

  // Persist upload confirmation timestamp in state and IndexedDB cursor metadata
  const recordUploadConfirmed = useCallback(async (uid: string) => {
    const nowIso = new Date().toISOString();
    setLastUploadAt(nowIso);
    setLastSyncedAt(nowIso);
    const prev = await idbGetAuthMeta<SyncCursorMeta>(getSyncCursorKey(uid));
    await idbSetAuthMeta(getSyncCursorKey(uid), {
      customersSyncMs: prev?.customersSyncMs || 0,
      suppliersSyncMs: prev?.suppliersSyncMs || 0,
      entriesSyncMs: prev?.entriesSyncMs || 0,
      trashSyncMs: prev?.trashSyncMs || 0,
      lastDownloadAt: prev?.lastDownloadAt ?? null,
      lastUploadAt: nowIso,
    });
  }, []);

  // Durable per-record pending_sync queue helpers (coalesces duplicate edits safely)
  const enqueuePendingMutation = useCallback(
    async (
      ownerId: string,
      collectionName: PendingSyncCollection,
      recordId: string,
      operation: 'create' | 'update' | 'delete',
      payload: Record<string, unknown>
    ) => {
      if (!ownerId || ownerId === 'local') return;
      const itemId = buildPendingItemId(ownerId, collectionName, recordId);
      const existing = pendingQueueRef.current.find((i) => i.id === itemId);
      const decision = mergePendingQueueItem(existing, {
        ownerId,
        collection: collectionName,
        recordId,
        operation,
        payload,
      });

      if (decision.action === 'delete') {
        const next = pendingQueueRef.current.filter((i) => i.id !== decision.id);
        pendingQueueRef.current = next;
        setPendingQueue(next);
        await idbDeletePendingItem(decision.id);
        return;
      }

      const next = [
        ...pendingQueueRef.current.filter((i) => i.id !== decision.item.id),
        decision.item,
      ];
      pendingQueueRef.current = next;
      setPendingQueue(next);
      setConfirmedCloudSync(false);
      await idbPutPendingItem(decision.item);
    },
    []
  );

  const confirmPendingUploaded = useCallback(
    async (ownerId: string, collectionName: PendingSyncCollection, recordId: string) => {
      const itemId = buildPendingItemId(ownerId, collectionName, recordId);
      const next = pendingQueueRef.current.filter((i) => i.id !== itemId);
      pendingQueueRef.current = next;
      setPendingQueue(next);
      await idbDeletePendingItem(itemId);
      await recordUploadConfirmed(ownerId);
      if (next.length === 0) {
        setSyncError(null);
        setConfirmedCloudSync(true);
      }
    },
    [recordUploadConfirmed]
  );

  const markPendingFailed = useCallback(
    async (ownerId: string, collectionName: PendingSyncCollection, recordId: string, err: unknown) => {
      const itemId = buildPendingItemId(ownerId, collectionName, recordId);
      const existing = pendingQueueRef.current.find((i) => i.id === itemId);
      const msg = err instanceof Error ? err.message : String(err);
      if (existing) {
        const updated: PendingSyncItem = {
          ...existing,
          attempts: existing.attempts + 1,
          lastError: msg.slice(0, 240),
          updatedAtMs: Date.now(),
        };
        const next = pendingQueueRef.current.map((i) => (i.id === itemId ? updated : i));
        pendingQueueRef.current = next;
        setPendingQueue(next);
        await idbPutPendingItem(updated);
      }
      const classified = classifyAuthError(err);
      if (classified.requiresReauth) {
        setReauthRequired(true);
        setSyncError(classified.message);
      } else {
        setSyncError('Sync error — local copy preserved. Will retry automatically when online.');
      }
      setConfirmedCloudSync(false);
    },
    []
  );

  // Flush ONLY queued records in parent-first order (never re-uploads 50,000 unchanged rows!)
  const flushPendingQueue = useCallback(
    async (uid: string): Promise<{ uploaded: number; failed: number }> => {
      if (!user || !isOnline || flushInFlightRef.current) {
        return { uploaded: 0, failed: 0 };
      }
      flushInFlightRef.current = true;
      let uploaded = 0;
      let failed = 0;
      try {
        const rawQueue = await idbLoadPendingQueue(uid);
        pendingQueueRef.current = rawQueue;
        setPendingQueue(rawQueue);
        if (rawQueue.length === 0) {
          return { uploaded: 0, failed: 0 };
        }

        const ordered = sortPendingItemsForUpload(rawQueue);
        setIsSyncing(true);

        for (const item of ordered) {
          if (!navigator.onLine) break;
          const colPath = `users/${uid}/${item.collection}`;
          const docRef = doc(db, colPath, item.recordId);
          try {
            if (item.operation === 'delete') {
              await deleteDoc(docRef);
            } else if (item.collection === 'profile') {
              const p = item.payload;
              if (profileExistsRef.current) {
                await updateDoc(doc(db, 'users', uid), {
                  shopName: String(p.shopName || 'Rooh e Rawah'),
                  ownerPhone: String(p.ownerPhone || ''),
                  email: String(p.email || user.email || ''),
                  updatedAt: serverTimestamp(),
                });
              } else {
                await setDoc(doc(db, 'users', uid), {
                  ownerId: uid,
                  shopName: String(p.shopName || 'Rooh e Rawah'),
                  ownerPhone: String(p.ownerPhone || ''),
                  email: String(p.email || user.email || ''),
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
                profileExistsRef.current = true;
              }
            } else {
              const cleanPayload = stripUndefinedForCloud(item.payload);
              if (item.operation === 'update') {
                const { ownerId: _o, createdAt: _c, updatedAt: _u, id: _id, partyType: _pt, partyId: _pid, ...upd } =
                  cleanPayload;
                await updateDoc(docRef, {
                  ...upd,
                  ...(item.collection === 'entries' ? {} : {}),
                  updatedAt: serverTimestamp(),
                });
              } else {
                const { id: _id, createdAt: _c, updatedAt: _u, ...ins } = cleanPayload;
                await setDoc(docRef, {
                  ...ins,
                  ownerId: uid,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
              }
            }

            await confirmPendingUploaded(uid, item.collection, item.recordId);
            uploaded += 1;
          } catch (err) {
            failed += 1;
            await markPendingFailed(uid, item.collection, item.recordId, err);
          }
        }

        if (uploaded > 0) {
          void fetchCollectionCountsFromCloud(uid).then((counts) => setCloudCounts(counts));
          if (failed === 0) {
            notify(`Uploaded ${uploaded} pending change${uploaded === 1 ? '' : 's'} — confirmed by Firebase.`, 'success');
          }
        }
        return { uploaded, failed };
      } finally {
        flushInFlightRef.current = false;
        setIsSyncing(false);
      }
    },
    [user, isOnline, confirmPendingUploaded, markPendingFailed, notify]
  );

  // Automatic flush of THIS account's pending_sync queue (and legacy unsynced mirror if any)
  const syncAuthorizedOfflineMirror = useCallback(async () => {
    if (!user || !isOnline) return;
    const queueRes = await flushPendingQueue(user.uid);
    const mirrorKey = getUserMirrorKey(user.uid);
    const snap = await idbLoadSnapshot(mirrorKey);

    if (queueRes.failed > 0 || pendingQueueRef.current.length > 0) {
      return;
    }

    if (!snap.hasUnsyncedLocalData) {
      skipMirrorSaveForUidRef.current = null;
      return;
    }

    // Legacy safety net: only clear hasUnsyncedLocalData after confirming uploads
    await idbSaveSnapshot(mirrorKey, { ...snap, hasUnsyncedLocalData: false });
    skipMirrorSaveForUidRef.current = null;
    setPendingLocalCount(0);
  }, [user, isOnline, flushPendingQueue]);

  // Automatically sync pending writes AND pull cloud changes whenever internet reconnects!
  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = isOnline;
    if (!user || !isOnline) return;

    if (!wasOnline) {
      // Transitioned offline -> online: trigger delta download too so changes from other devices arrive!
      setSyncEpoch((prev) => prev + 1);
    }

    let active = true;
    const flush = async () => {
      await syncAuthorizedOfflineMirror();
      try {
        await waitForPendingWrites(db);
        if (active && pendingQueueRef.current.length === 0) {
          setSyncError(null);
          setConfirmedCloudSync(true);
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

    // Auto-retry failed/pending uploads every 15s while online
    const retryTimer = window.setInterval(() => {
      if (active && pendingQueueRef.current.length > 0 && navigator.onLine) {
        void flushPendingQueue(user.uid);
      }
    }, 15000);

    return () => {
      active = false;
      window.clearInterval(retryTimer);
    };
  }, [user, isOnline, syncAuthorizedOfflineMirror, flushPendingQueue]);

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
  const findSavedOfflineProfile = useCallback(async (): Promise<AuthorizedOfflineProfile | null> => {
    const lastUid = await getLastActiveOfflineUid();
    const direct = lastUid ? await loadOfflineProfile(lastUid) : null;
    if (canUseOfflineSession(direct) || canUnlockOfflineWithPin(direct)) return direct;
    const all = await loadAllAuthorizedOfflineProfiles();
    return all.find((p) => canUseOfflineSession(p) || canUnlockOfflineWithPin(p)) ?? direct;
  }, []);

  const handleSignInGoogle = useCallback(async (): Promise<boolean> => {
    setAuthError(null);
    if (!isOnline) {
      const saved = await findSavedOfflineProfile();
      if (canUseOfflineSession(saved) || canUnlockOfflineWithPin(saved)) {
        setOfflineProfile(saved);
        setOfflineSessionActive(true);
        setPinUnlockedUid(null);
        notify(`Opened saved offline account (${saved.email}). Changes will sync automatically when internet returns.`, 'info');
        return false;
      }
      setAuthError(
        'No saved shop account found on this device yet. Connect to the internet once and sign in with Google to download your ledger for offline use.'
      );
      return false;
    }
    try {
      const result = await signInWithPopup(auth, googleProvider);
      if (!result.user.emailVerified) {
        await signOut(auth).catch(() => {});
        setAuthError(
          'Your Google email address is not verified. Please verify it with Google first.'
        );
        return false;
      }
      if (!isAuthorizedOwnerEmail(result.user.email)) {
        await signOut(auth).catch(() => {});
        setAuthError(UNAUTHORIZED_OWNER_MESSAGE);
        return false;
      }
      explicitSignOutRef.current = false;
      setReauthRequired(false);
      setSignedOutOfflineNotice(false);
      setOfflineSessionActive(false);
      setPinUnlockedUid(result.user.uid);
      notify('Signed in securely. Offline changes will auto-sync.', 'success');
      return true;
    } catch (error) {
      const classified = classifyAuthError(error);
      if (!classified.cancelled) {
        setAuthError(classified.message);
      }
      return false;
    }
  }, [isOnline, findSavedOfflineProfile, notify]);

  const handleContinueOfflineAuthorized = useCallback(async () => {
    setAuthError(null);
    const stored = await findSavedOfflineProfile();
    if (!canUseOfflineSession(stored) && !canUnlockOfflineWithPin(stored)) {
      setOfflineProfile(stored);
      setOfflineSessionActive(false);
      setAuthError(
        'No offline-ready account found on this device. Connect online once, sign in with Google, and set a 4-digit PIN inside Backup to unlock offline anytime.'
      );
      return;
    }
    setOfflineProfile(stored);
    setOfflineSessionActive(true);
    setPinUnlockedUid(null);
  }, [findSavedOfflineProfile]);

  const handleSignOut = useCallback(async () => {
    const uidToMark = activeUid || null;
    explicitSignOutRef.current = true;
    try {
      if (uidToMark) {
        const existing = await loadOfflineProfile(uidToMark);
        if (existing) {
          const updated = {
            ...existing,
            loggedOutAt: new Date().toISOString(),
          };
          await saveOfflineProfile(updated);
          setOfflineProfile(updated);
        }
      }
      await clearLastActiveOfflineUid();
      await signOut(auth).catch(() => {});
    } finally {
      setUser(null);
      setOfflineSessionActive(false);
      setPinUnlockedUid(null);
      setReauthRequired(false);
      setSignedOutOfflineNotice(true);
      resetInMemoryState();
      notify('Signed out. Your cloud and device records are preserved safely.', 'info');
    }
  }, [activeUid, resetInMemoryState, notify]);

  const unlockWithPin = useCallback(
    async (pin: string): Promise<{ ok: boolean; error: string | null; lockoutRemainingMs: number }> => {
      if (!activeUid) {
        return { ok: false, error: 'Sign in with Google online first.', lockoutRemainingMs: 0 };
      }
      const latest = (await loadOfflineProfile(activeUid)) ?? offlineProfile;
      if (!latest || latest.uid !== activeUid || (!canUseOfflineSession(latest) && !canUnlockOfflineWithPin(latest))) {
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
      if (!user) {
        return {
          ok: false,
          error: 'Sign in with Google first to set or change your offline PIN.',
        };
      }
      if (!isOnline) {
        return {
          ok: false,
          error: 'Connect to the internet first to set or change your offline PIN.',
        };
      }
      try {
        const verifier = await createPinVerifier(pin, PIN_PBKDF2_ITERATIONS);
        const existing =
          (await loadOfflineProfile(user.uid)) ??
          createOrUpdateOnlineOfflineProfile(offlineProfile, {
            uid: user.uid,
            email: user.email || '',
            displayName: user.displayName || user.email || 'Shop Owner',
            emailVerified: true,
          });
        const next: AuthorizedOfflineProfile = {
          ...existing,
          uid: user.uid,
          email: user.email || existing.email,
          emailVerified: true,
          loggedOutAt: null,
          pinEnabled: true,
          pinSaltBase64: verifier.saltBase64,
          pinHashBase64: verifier.hashBase64,
          pinIterations: verifier.iterations,
          failedPinAttempts: 0,
          lockoutUntilMs: 0,
        };
        const saved = await saveOfflineProfile(next);
        const linked = await setLastActiveOfflineUid(user.uid);
        const verified = saved ? await loadOfflineProfile(user.uid) : null;
        if (
          !saved ||
          !linked ||
          !verified ||
          !verified.pinEnabled ||
          verified.pinHashBase64 !== next.pinHashBase64
        ) {
          return {
            ok: false,
            error:
              'Your browser blocked saving the PIN to device storage (IndexedDB). Close other tabs of this app, make sure you are not in Private/Incognito mode, and try again.',
          };
        }
        setOfflineProfile(verified);
        setPinUnlockedUid(user.uid);
        notify('Offline 4-digit PIN lock saved on this device.', 'success');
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
    if (!user) {
      return {
        ok: false,
        error: 'Sign in with Google first to turn off your offline PIN.',
      };
    }
    if (!isOnline) {
      return {
        ok: false,
        error: 'Connect to the internet first to turn off your offline PIN.',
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
    const saved = await saveOfflineProfile(next);
    if (!saved) {
      return {
        ok: false,
        error:
          'Could not update device storage (IndexedDB) to turn off the PIN. Close other tabs of this app and try again.',
      };
    }
    setOfflineProfile(next);
    setPinUnlockedUid(user.uid);
    notify('Offline PIN lock turned off.', 'info');
    return { ok: true, error: null };
  }, [user, isOnline, notify]);

  const handleManualSync = useCallback(async () => {
    if (!isOnline) {
      notify('Offline — saved locally. Changes upload automatically when internet returns.', 'info');
      return;
    }
    if (!user) {
      notify('Sign in with Google online to resume automatic cloud sync.', 'info');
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
        const opType: 'create' | 'update' = input.id ? 'update' : 'create';
        const cloudFields = {
          name: record.name,
          phone: record.phone,
          cnic: record.cnic,
          address: record.address,
          notes: record.notes,
          isInactive: record.isInactive,
          ...(openingBalance !== undefined ? { openingBalance } : {}),
          version: record.version,
          clientUpdatedAt: record.clientUpdatedAt,
        };
        setCustomers((prev) =>
          sortByNameAsc(input.id ? prev.map((c) => (c.id === id ? record : c)) : [...prev, record])
        );
        void enqueuePendingMutation(uid, 'customers', id, opType, cloudFields);

        if (isOnline) {
          const writePromise = input.id
            ? updateDoc(ref, { ...cloudFields, updatedAt: serverTimestamp() })
            : setDoc(ref, {
                ownerId: uid,
                ...cloudFields,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
          void writePromise
            .then(() => {
              void confirmPendingUploaded(uid, 'customers', id);
              void fetchCollectionCountsFromCloud(uid).then((counts) => setCloudCounts(counts));
              notify(
                input.id
                  ? 'Customer updated & synced.'
                  : 'Customer added & synced to Firebase.'
              );
            })
            .catch((err) => {
              void markPendingFailed(uid, 'customers', id, err);
              notify('Customer saved locally — sync failed; will retry.', 'error');
            });
          notify(input.id ? 'Saving customer update...' : 'Saving customer to cloud...', 'info');
        } else {
          notify('Customer saved offline — waiting for sync.', 'info');
        }
      } else {
        const nextList = sortByNameAsc(
          input.id ? customers.map((c) => (c.id === id ? record : c)) : [...customers, record]
        );
        setCustomers(nextList);
        saveOfflineAccountState({ customers: nextList });
        if (activeUid) {
          void enqueuePendingMutation(activeUid, 'customers', id, input.id ? 'update' : 'create', {
            name: record.name,
            phone: record.phone,
            cnic: record.cnic,
            address: record.address,
            notes: record.notes,
            isInactive: record.isInactive,
            ...(openingBalance !== undefined ? { openingBalance } : {}),
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
          });
        }
        notify('Customer saved offline — waiting for sync.', 'info');
      }
      return id;
    },
    [
      user,
      activeUid,
      customers,
      isOnline,
      saveOfflineAccountState,
      recordConflict,
      enqueuePendingMutation,
      confirmPendingUploaded,
      markPendingFailed,
      notify,
    ]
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
        const trashPayload = {
          ownerId: uid,
          itemType: trashRecord.itemType,
          itemId: trashRecord.itemId,
          title: trashRecord.title,
          subtitle: trashRecord.subtitle,
          amount: trashRecord.amount,
          entryCount: trashRecord.entryCount,
          deletedDate: trashRecord.deletedDate,
          payloadJson: trashRecord.payloadJson,
        };
        setCustomers((prev) => prev.filter((c) => c.id !== customerId));
        setEntries((prev) =>
          prev.filter((e) => !(e.partyType === 'customer' && e.partyId === customerId))
        );
        setTrash((prev) => sortByDateDesc([trashRecord, ...prev.filter((t) => t.id !== trashRecord.id)]));

        void enqueuePendingMutation(uid, 'trash', trashId, 'create', trashPayload);
        for (const en of linkedEntries) {
          void enqueuePendingMutation(uid, 'entries', en.id, 'delete', {});
        }
        void enqueuePendingMutation(uid, 'customers', customerId, 'delete', {});

        if (isOnline) {
          void setDoc(doc(db, `users/${uid}/trash`, trashId), {
            ...trashPayload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
            .then(() => confirmPendingUploaded(uid, 'trash', trashId))
            .catch((err) => void markPendingFailed(uid, 'trash', trashId, err));

          const allTargets = [
            ...linkedEntries.map((en) => ({
              col: 'entries' as const,
              id: en.id,
              ref: doc(db, `users/${uid}/entries`, en.id),
            })),
            { col: 'customers' as const, id: customerId, ref: doc(db, `users/${uid}/customers`, customerId) },
          ];
          for (const chunk of chunkArray(allTargets, BATCH_CHUNK_SIZE)) {
            const batch = writeBatch(db);
            for (const item of chunk) batch.delete(item.ref);
            void batch
              .commit()
              .then(() => {
                for (const item of chunk) {
                  void confirmPendingUploaded(uid, item.col, item.id);
                }
                void fetchCollectionCountsFromCloud(uid).then((counts) => setCloudCounts(counts));
              })
              .catch((err) => {
                for (const item of chunk) {
                  void markPendingFailed(uid, item.col, item.id, err);
                }
              });
          }
        }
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
        if (activeUid) {
          void enqueuePendingMutation(activeUid, 'trash', trashId, 'create', {
            ownerId: activeUid,
            itemType: trashRecord.itemType,
            itemId: trashRecord.itemId,
            title: trashRecord.title,
            subtitle: trashRecord.subtitle,
            amount: trashRecord.amount,
            entryCount: trashRecord.entryCount,
            deletedDate: trashRecord.deletedDate,
            payloadJson: trashRecord.payloadJson,
          });
          for (const en of linkedEntries) {
            void enqueuePendingMutation(activeUid, 'entries', en.id, 'delete', {});
          }
          void enqueuePendingMutation(activeUid, 'customers', customerId, 'delete', {});
        }
      }
      notify(`Moved ${target.name} to Trash box. Restore anytime.`, 'info');
    },
    [
      user,
      activeUid,
      isOnline,
      customers,
      entries,
      trash,
      saveOfflineAccountState,
      enqueuePendingMutation,
      confirmPendingUploaded,
      markPendingFailed,
      notify,
    ]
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
        const opType: 'create' | 'update' = input.id ? 'update' : 'create';
        const cloudFields = {
          name: record.name,
          phone: record.phone,
          company: record.company,
          notes: record.notes,
          isInactive: record.isInactive,
          ...(openingBalance !== undefined ? { openingBalance } : {}),
          version: record.version,
          clientUpdatedAt: record.clientUpdatedAt,
        };
        setSuppliers((prev) =>
          sortByNameAsc(input.id ? prev.map((s) => (s.id === id ? record : s)) : [...prev, record])
        );
        void enqueuePendingMutation(uid, 'suppliers', id, opType, cloudFields);

        if (isOnline) {
          const writePromise = input.id
            ? updateDoc(ref, { ...cloudFields, updatedAt: serverTimestamp() })
            : setDoc(ref, {
                ownerId: uid,
                ...cloudFields,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
          void writePromise
            .then(() => {
              void confirmPendingUploaded(uid, 'suppliers', id);
              void fetchCollectionCountsFromCloud(uid).then((counts) => setCloudCounts(counts));
              notify(
                input.id
                  ? 'Supplier updated & synced.'
                  : 'Supplier added & synced to Firebase.'
              );
            })
            .catch((err) => {
              void markPendingFailed(uid, 'suppliers', id, err);
              notify('Supplier saved locally — sync failed; will retry.', 'error');
            });
          notify(input.id ? 'Saving supplier update...' : 'Saving supplier to cloud...', 'info');
        } else {
          notify('Supplier saved offline — waiting for sync.', 'info');
        }
      } else {
        const nextList = sortByNameAsc(
          input.id ? suppliers.map((s) => (s.id === id ? record : s)) : [...suppliers, record]
        );
        setSuppliers(nextList);
        saveOfflineAccountState({ suppliers: nextList });
        if (activeUid) {
          void enqueuePendingMutation(activeUid, 'suppliers', id, input.id ? 'update' : 'create', {
            name: record.name,
            phone: record.phone,
            company: record.company,
            notes: record.notes,
            isInactive: record.isInactive,
            ...(openingBalance !== undefined ? { openingBalance } : {}),
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
          });
        }
        notify('Supplier saved offline — waiting for sync.', 'info');
      }
      return id;
    },
    [
      user,
      activeUid,
      suppliers,
      isOnline,
      saveOfflineAccountState,
      recordConflict,
      enqueuePendingMutation,
      confirmPendingUploaded,
      markPendingFailed,
      notify,
    ]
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
        const trashPayload = {
          ownerId: uid,
          itemType: trashRecord.itemType,
          itemId: trashRecord.itemId,
          title: trashRecord.title,
          subtitle: trashRecord.subtitle,
          amount: trashRecord.amount,
          entryCount: trashRecord.entryCount,
          deletedDate: trashRecord.deletedDate,
          payloadJson: trashRecord.payloadJson,
        };
        setSuppliers((prev) => prev.filter((s) => s.id !== supplierId));
        setEntries((prev) =>
          prev.filter((e) => !(e.partyType === 'supplier' && e.partyId === supplierId))
        );
        setTrash((prev) => sortByDateDesc([trashRecord, ...prev.filter((t) => t.id !== trashRecord.id)]));

        void enqueuePendingMutation(uid, 'trash', trashId, 'create', trashPayload);
        for (const en of linkedEntries) {
          void enqueuePendingMutation(uid, 'entries', en.id, 'delete', {});
        }
        void enqueuePendingMutation(uid, 'suppliers', supplierId, 'delete', {});

        if (isOnline) {
          void setDoc(doc(db, `users/${uid}/trash`, trashId), {
            ...trashPayload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
            .then(() => confirmPendingUploaded(uid, 'trash', trashId))
            .catch((err) => void markPendingFailed(uid, 'trash', trashId, err));

          const allTargets = [
            ...linkedEntries.map((en) => ({
              col: 'entries' as const,
              id: en.id,
              ref: doc(db, `users/${uid}/entries`, en.id),
            })),
            { col: 'suppliers' as const, id: supplierId, ref: doc(db, `users/${uid}/suppliers`, supplierId) },
          ];
          for (const chunk of chunkArray(allTargets, BATCH_CHUNK_SIZE)) {
            const batch = writeBatch(db);
            for (const item of chunk) batch.delete(item.ref);
            void batch
              .commit()
              .then(() => {
                for (const item of chunk) {
                  void confirmPendingUploaded(uid, item.col, item.id);
                }
                void fetchCollectionCountsFromCloud(uid).then((counts) => setCloudCounts(counts));
              })
              .catch((err) => {
                for (const item of chunk) {
                  void markPendingFailed(uid, item.col, item.id, err);
                }
              });
          }
        }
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
        if (activeUid) {
          void enqueuePendingMutation(activeUid, 'trash', trashId, 'create', {
            ownerId: activeUid,
            itemType: trashRecord.itemType,
            itemId: trashRecord.itemId,
            title: trashRecord.title,
            subtitle: trashRecord.subtitle,
            amount: trashRecord.amount,
            entryCount: trashRecord.entryCount,
            deletedDate: trashRecord.deletedDate,
            payloadJson: trashRecord.payloadJson,
          });
          for (const en of linkedEntries) {
            void enqueuePendingMutation(activeUid, 'entries', en.id, 'delete', {});
          }
          void enqueuePendingMutation(activeUid, 'suppliers', supplierId, 'delete', {});
        }
      }
      notify(`Moved ${target.name} to Trash box. Restore anytime.`, 'info');
    },
    [
      user,
      activeUid,
      isOnline,
      suppliers,
      entries,
      trash,
      saveOfflineAccountState,
      enqueuePendingMutation,
      confirmPendingUploaded,
      markPendingFailed,
      notify,
    ]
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
        const opType: 'create' | 'update' = input.id ? 'update' : 'create';
        const cloudFields = {
          partyType: record.partyType,
          partyId: record.partyId,
          entryType: record.entryType,
          amount: record.amount,
          items: record.items,
          note: record.note,
          entryDate: record.entryDate,
          version: record.version,
          clientUpdatedAt: record.clientUpdatedAt,
        };
        setEntries((prev) =>
          (input.id ? prev.map((e) => (e.id === id ? record : e)) : [record, ...prev]).sort(
            compareEntriesDesc
          )
        );
        void enqueuePendingMutation(uid, 'entries', id, opType, cloudFields);

        if (isOnline) {
          const writePromise = input.id
            ? updateDoc(ref, {
                entryType: record.entryType,
                amount: record.amount,
                items: record.items,
                note: record.note,
                entryDate: record.entryDate,
                version: record.version,
                clientUpdatedAt: record.clientUpdatedAt,
                updatedAt: serverTimestamp(),
              })
            : setDoc(ref, {
                ownerId: uid,
                ...cloudFields,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
          void writePromise
            .then(() => {
              void confirmPendingUploaded(uid, 'entries', id);
              void fetchCollectionCountsFromCloud(uid).then((counts) => setCloudCounts(counts));
              notify(input.id ? 'Entry updated & synced.' : 'Entry saved & synced to Firebase.');
            })
            .catch((err) => {
              void markPendingFailed(uid, 'entries', id, err);
              notify('Entry saved locally — sync failed; will retry.', 'error');
            });
          notify('Saving entry to cloud...', 'info');
        } else {
          notify('Entry saved offline — waiting for sync.', 'info');
        }
      } else {
        const nextList = sortByDateDesc(
          input.id ? entries.map((e) => (e.id === id ? record : e)) : [record, ...entries]
        );
        setEntries(nextList);
        saveOfflineAccountState({ entries: nextList });
        if (activeUid) {
          void enqueuePendingMutation(activeUid, 'entries', id, input.id ? 'update' : 'create', {
            partyType: record.partyType,
            partyId: record.partyId,
            entryType: record.entryType,
            amount: record.amount,
            items: record.items,
            note: record.note,
            entryDate: record.entryDate,
            version: record.version,
            clientUpdatedAt: record.clientUpdatedAt,
          });
        }
        notify('Entry saved offline — waiting for sync.', 'info');
      }
    },
    [
      user,
      activeUid,
      entries,
      isOnline,
      saveOfflineAccountState,
      recordConflict,
      enqueuePendingMutation,
      confirmPendingUploaded,
      markPendingFailed,
      notify,
    ]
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
        const trashPayload = {
          ownerId: uid,
          itemType: trashRecord.itemType,
          itemId: trashRecord.itemId,
          title: trashRecord.title,
          subtitle: trashRecord.subtitle,
          amount: trashRecord.amount,
          entryCount: trashRecord.entryCount,
          deletedDate: trashRecord.deletedDate,
          payloadJson: trashRecord.payloadJson,
        };
        setEntries((prev) => prev.filter((e) => e.id !== entryId));
        setTrash((prev) => sortByDateDesc([trashRecord, ...prev.filter((t) => t.id !== trashRecord.id)]));

        void enqueuePendingMutation(uid, 'trash', trashId, 'create', trashPayload);
        void enqueuePendingMutation(uid, 'entries', entryId, 'delete', {});

        if (isOnline) {
          void setDoc(doc(db, `users/${uid}/trash`, trashId), {
            ...trashPayload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
            .then(() => confirmPendingUploaded(uid, 'trash', trashId))
            .catch((err) => void markPendingFailed(uid, 'trash', trashId, err));

          void deleteDoc(doc(db, `users/${uid}/entries`, entryId))
            .then(() => {
              void confirmPendingUploaded(uid, 'entries', entryId);
              void fetchCollectionCountsFromCloud(uid).then((counts) => setCloudCounts(counts));
            })
            .catch((err) => void markPendingFailed(uid, 'entries', entryId, err));
        }
      } else {
        const nextEntries = entries.filter((e) => e.id !== entryId);
        const nextTrash = sortByDateDesc([trashRecord, ...trash]);
        setEntries(nextEntries);
        setTrash(nextTrash);
        saveOfflineAccountState({ entries: nextEntries, trash: nextTrash });
        if (activeUid) {
          void enqueuePendingMutation(activeUid, 'trash', trashId, 'create', {
            ownerId: activeUid,
            itemType: trashRecord.itemType,
            itemId: trashRecord.itemId,
            title: trashRecord.title,
            subtitle: trashRecord.subtitle,
            amount: trashRecord.amount,
            entryCount: trashRecord.entryCount,
            deletedDate: trashRecord.deletedDate,
            payloadJson: trashRecord.payloadJson,
          });
          void enqueuePendingMutation(activeUid, 'entries', entryId, 'delete', {});
        }
      }
      notify('Entry moved to Trash box. Restore anytime.', 'info');
    },
    [
      user,
      activeUid,
      isOnline,
      entries,
      customers,
      suppliers,
      trash,
      saveOfflineAccountState,
      enqueuePendingMutation,
      confirmPendingUploaded,
      markPendingFailed,
      notify,
    ]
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

  const syncState: SyncState = useMemo(() => {
    const hasPendingWrites =
      pendingFlags.profile ||
      pendingFlags.customers ||
      pendingFlags.suppliers ||
      pendingFlags.entries ||
      pendingFlags.expenses ||
      pendingFlags.trash;
    const effectivePendingCount = user ? pendingQueue.length : pendingLocalCount;
    const syncPhase = computeSyncPhase({
      isOnline,
      isCloudMode: Boolean(user),
      isSyncing,
      hasPendingWrites,
      pendingCount: effectivePendingCount,
      syncError,
      hasConfirmedCloudSync: confirmedCloudSync,
    });
    return {
      isOnline,
      mode: user ? 'cloud' : 'local',
      hasPendingWrites,
      isFromCache:
        cacheFlags.customers ||
        cacheFlags.suppliers ||
        cacheFlags.entries ||
        cacheFlags.expenses ||
        cacheFlags.trash,
      isSyncing,
      lastSyncedAt,
      lastDownloadAt,
      lastUploadAt,
      pendingLocalCount: effectivePendingCount,
      syncError,
      conflictCount: conflicts.length,
      syncPhase,
      cloudCustomerCount: cloudCounts.customers,
      cloudSupplierCount: cloudCounts.suppliers,
      cloudEntryCount: cloudCounts.entries,
      localCustomerCount: customers.length,
      localSupplierCount: suppliers.length,
      localEntryCount: entries.length,
      initialDownloadComplete,
      downloadProgressLabel,
    };
  }, [
    isOnline,
    user,
    pendingFlags,
    cacheFlags,
    isSyncing,
    lastSyncedAt,
    lastDownloadAt,
    lastUploadAt,
    pendingQueue.length,
    pendingLocalCount,
    syncError,
    conflicts.length,
    confirmedCloudSync,
    cloudCounts,
    customers.length,
    suppliers.length,
    entries.length,
    initialDownloadComplete,
    downloadProgressLabel,
  ]);

  return {
    authReady,
    user,
    activeUid,
    activeEmail,
    offlineSessionActive,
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
    expenses,
    trash,
    conflicts,
    storageHealth,
    syncState,
    handleSignInGoogle,
    handleContinueOfflineAuthorized,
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
