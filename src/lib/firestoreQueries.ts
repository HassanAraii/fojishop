import {
  collection,
  count,
  doc,
  documentId,
  getAggregateFromServer,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  sum,
  where,
  type QueryConstraint,
} from 'firebase/firestore';
import { db } from './firebase';
import type { Customer, EntryType, LedgerEntry, PartyType, Supplier } from '../types/khata';
import { sanitizeItems, todayIsoDate } from '../utils/khata';
import {
  DEFAULT_HISTORY_PAGE_SIZE,
  txTypeFilterToConstraints,
  type EntryCursor,
  type PartyTotals,
  type TransactionTypeFilter,
} from '../utils/ledgerQueries';

export interface CloudEntryPageResult {
  items: LedgerEntry[];
  hasNext: boolean;
  nextCursor: EntryCursor | null;
  readsUsed: number;
  source: 'cloud';
  indexRequired?: boolean;
  indexMessage?: string;
}

export interface CloudSingleEntryResult {
  entry: LedgerEntry | null;
  party: Customer | Supplier | null;
  readsUsed: number;
  source: 'cloud';
}

export interface CloudPartyTotalsResult extends PartyTotals {
  source: 'cloud';
  indexRequired?: boolean;
}

function mapCloudCustomer(id: string, data: Record<string, unknown>, ownerId: string): Customer {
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
    version:
      typeof data.version === 'number' && Number.isInteger(data.version) && data.version >= 1
        ? data.version
        : 1,
    clientUpdatedAt:
      typeof data.clientUpdatedAt === 'number' && Number.isFinite(data.clientUpdatedAt)
        ? data.clientUpdatedAt
        : 0,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function mapCloudSupplier(id: string, data: Record<string, unknown>, ownerId: string): Supplier {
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
    version:
      typeof data.version === 'number' && Number.isInteger(data.version) && data.version >= 1
        ? data.version
        : 1,
    clientUpdatedAt:
      typeof data.clientUpdatedAt === 'number' && Number.isFinite(data.clientUpdatedAt)
        ? data.clientUpdatedAt
        : 0,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

function mapCloudEntry(id: string, data: Record<string, unknown>, ownerId: string): LedgerEntry {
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
    version:
      typeof data.version === 'number' && Number.isInteger(data.version) && data.version >= 1
        ? data.version
        : 1,
    clientUpdatedAt:
      typeof data.clientUpdatedAt === 'number' && Number.isFinite(data.clientUpdatedAt)
        ? data.clientUpdatedAt
        : 0,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

export function isMissingIndexError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '');
  const msg = String((err as { message?: unknown }).message || '').toLowerCase();
  return (
    code === 'failed-precondition' ||
    msg.includes('requires an index') ||
    msg.includes('create_composite')
  );
}

function toPaise(val: number): number {
  return Number.isFinite(val) ? Math.round(val * 100) : 0;
}

function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

/**
 * Exact O(1) Firestore lookup by Transaction ID (1 read for entry + optional 1 read for parent party).
 * Works across 50,000+ historical records even when the entry is NOT cached on this device.
 */
export async function fetchEntryByIdFromCloud(
  uid: string,
  entryId: string
): Promise<CloudSingleEntryResult> {
  const cleanId = entryId.trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) {
    return { entry: null, party: null, readsUsed: 0, source: 'cloud' };
  }

  let readsUsed = 1;
  const snap = await getDoc(doc(db, `users/${uid}/entries`, cleanId));
  if (!snap.exists()) {
    return { entry: null, party: null, readsUsed, source: 'cloud' };
  }

  const entry = mapCloudEntry(snap.id, snap.data(), uid);
  if (entry.ownerId !== uid) {
    return { entry: null, party: null, readsUsed, source: 'cloud' };
  }

  let party: Customer | Supplier | null = null;
  if (entry.partyId && /^[a-zA-Z0-9_-]{1,128}$/.test(entry.partyId)) {
    readsUsed += 1;
    const partyCol = entry.partyType === 'customer' ? 'customers' : 'suppliers';
    const partySnap = await getDoc(doc(db, `users/${uid}/${partyCol}`, entry.partyId));
    if (partySnap.exists()) {
      party =
        entry.partyType === 'customer'
          ? mapCloudCustomer(partySnap.id, partySnap.data(), uid)
          : mapCloudSupplier(partySnap.id, partySnap.data(), uid);
    }
  }

  return { entry, party, readsUsed, source: 'cloud' };
}

/**
 * Direct Firestore query for a customer or supplier by exact phone number.
 */
export async function fetchPartiesByExactPhoneFromCloud(
  uid: string,
  partyType: PartyType,
  phone: string
): Promise<{ parties: Array<Customer | Supplier>; readsUsed: number }> {
  const cleanPhone = phone.trim();
  if (!cleanPhone) return { parties: [], readsUsed: 0 };
  const colPath = `users/${uid}/${partyType === 'customer' ? 'customers' : 'suppliers'}`;
  const q = query(
    collection(db, colPath),
    where('ownerId', '==', uid),
    where('phone', '==', cleanPhone),
    limit(20)
  );
  const snap = await getDocs(q);
  const parties = snap.docs.map((d) =>
    partyType === 'customer'
      ? mapCloudCustomer(d.id, d.data(), uid)
      : mapCloudSupplier(d.id, d.data(), uid)
  );
  return { parties, readsUsed: Math.max(1, snap.size) };
}

/**
 * Cursor-paginated server-side Firestore query for ledger entries.
 * - Always bounds reads to pageSize + 1 (never downloads all 50,000 entries).
 * - Uses deterministic orderBy('entryDate', 'desc'), orderBy(documentId(), 'desc')
 *   and startAfter(cursor.entryDate, cursor.id) so identical dates never skip or duplicate.
 */
export async function fetchEntriesPageFromCloud(params: {
  uid: string;
  partyType?: PartyType;
  partyId?: string;
  txType?: TransactionTypeFilter;
  fromDate?: string;
  toDate?: string;
  afterCursor?: EntryCursor | null;
  pageSize?: number;
}): Promise<CloudEntryPageResult> {
  const pageSize = Math.max(1, Math.min(200, params.pageSize ?? DEFAULT_HISTORY_PAGE_SIZE));
  const txConstraints = txTypeFilterToConstraints(params.txType);
  const partyType = txConstraints.partyType ?? params.partyType;
  const entryType = txConstraints.entryType;

  const constraints: QueryConstraint[] = [where('ownerId', '==', params.uid)];
  if (partyType) constraints.push(where('partyType', '==', partyType));
  if (params.partyId) constraints.push(where('partyId', '==', params.partyId));
  if (entryType) constraints.push(where('entryType', '==', entryType));
  if (params.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(params.fromDate)) {
    constraints.push(where('entryDate', '>=', params.fromDate));
  }
  if (params.toDate && /^\d{4}-\d{2}-\d{2}$/.test(params.toDate)) {
    constraints.push(where('entryDate', '<=', params.toDate));
  }

  constraints.push(orderBy('entryDate', 'desc'));
  constraints.push(orderBy(documentId(), 'desc'));

  if (params.afterCursor) {
    constraints.push(startAfter(params.afterCursor.entryDate, params.afterCursor.id));
  }

  constraints.push(limit(pageSize + 1));

  try {
    const q = query(collection(db, `users/${params.uid}/entries`), ...constraints);
    const snap = await getDocs(q);
    const seen = new Set<string>();
    const allDocs: LedgerEntry[] = [];
    for (const d of snap.docs) {
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      allDocs.push(mapCloudEntry(d.id, d.data(), params.uid));
    }

    const hasNext = snap.docs.length > pageSize;
    const items = hasNext ? allDocs.slice(0, pageSize) : allDocs;
    const last = items[items.length - 1];

    return {
      items,
      hasNext,
      nextCursor: hasNext && last ? { entryDate: last.entryDate, id: last.id } : null,
      readsUsed: Math.max(1, snap.size),
      source: 'cloud',
    };
  } catch (err) {
    if (isMissingIndexError(err)) {
      return {
        items: [],
        hasNext: false,
        nextCursor: null,
        readsUsed: 0,
        source: 'cloud',
        indexRequired: true,
        indexMessage:
          'A Firestore composite index is required for this server-side filter. See Backup & Sync or firestore.indexes.json to create it; showing locally saved records meanwhile.',
      };
    }
    throw err;
  }
}

/**
 * Computes exact complete-history totals for one customer or supplier using Firestore
 * server-side aggregation (sum + count) without downloading every transaction document.
 */
export async function fetchPartyTotalsFromCloud(
  uid: string,
  partyType: PartyType,
  partyId: string,
  openingBalance: number = 0
): Promise<CloudPartyTotalsResult> {
  const creditType: EntryType = partyType === 'customer' ? 'udhaar' : 'purchase';
  const baseCol = collection(db, `users/${uid}/entries`);

  const creditQuery = query(
    baseCol,
    where('ownerId', '==', uid),
    where('partyType', '==', partyType),
    where('partyId', '==', partyId),
    where('entryType', '==', creditType)
  );
  const paymentQuery = query(
    baseCol,
    where('ownerId', '==', uid),
    where('partyType', '==', partyType),
    where('partyId', '==', partyId),
    where('entryType', '==', 'payment')
  );

  try {
    const [creditAgg, payAgg] = await Promise.all([
      getAggregateFromServer(creditQuery, {
        totalAmount: sum('amount'),
        totalCount: count(),
      }),
      getAggregateFromServer(paymentQuery, {
        totalAmount: sum('amount'),
        totalCount: count(),
      }),
    ]);

    const creditPaise = toPaise(Number(creditAgg.data().totalAmount) || 0);
    const paidPaise = toPaise(Number(payAgg.data().totalAmount) || 0);
    const entryCount =
      (Number(creditAgg.data().totalCount) || 0) + (Number(payAgg.data().totalCount) || 0);
    const balancePaise = toPaise(openingBalance) + creditPaise - paidPaise;

    return {
      balance: fromPaise(balancePaise),
      totalCredit: fromPaise(creditPaise),
      totalPaid: fromPaise(paidPaise),
      entryCount,
      source: 'cloud',
    };
  } catch (err) {
    if (isMissingIndexError(err)) {
      return {
        balance: 0,
        totalCredit: 0,
        totalPaid: 0,
        entryCount: 0,
        source: 'cloud',
        indexRequired: true,
      };
    }
    throw err;
  }
}

export interface CloudCollectionCounts {
  customers: number | null;
  suppliers: number | null;
  entries: number | null;
}

/**
 * Fetches exact server-side document counts for customers, suppliers, and entries
 * using getCountFromServer (much cheaper than downloading documents).
 */
export async function fetchCollectionCountsFromCloud(uid: string): Promise<CloudCollectionCounts> {
  const countOne = async (colName: 'customers' | 'suppliers' | 'entries'): Promise<number | null> => {
    try {
      const q = query(
        collection(db, `users/${uid}/${colName}`),
        where('ownerId', '==', uid)
      );
      const snap = await getCountFromServer(q);
      return Number(snap.data().count);
    } catch {
      return null;
    }
  };
  const [customers, suppliers, entries] = await Promise.all([
    countOne('customers'),
    countOne('suppliers'),
    countOne('entries'),
  ]);
  return { customers, suppliers, entries };
}
