import type { Customer, EntryType, LedgerEntry, PartyType, Supplier } from '../types/khata';
import { normalizePakistanPhone } from './khata';

export const DEFAULT_HISTORY_PAGE_SIZE = 50;
export const HISTORY_PAGE_SIZE_OPTIONS = [50, 100] as const;

export interface EntryCursor {
  entryDate: string;
  id: string;
}

export type TransactionTypeFilter =
  | 'all'
  | 'udhaar'
  | 'customer_payment'
  | 'purchase'
  | 'supplier_payment';

export interface TransactionSearchFilter {
  /** Exact transaction ID or text query (customer name, mobile, supplier name, note, or entry ID) */
  query?: string;
  /** Exact transaction ID (takes priority over broad text query) */
  entryId?: string;
  /** Restrict to customer or supplier transactions */
  partyType?: PartyType;
  /** Restrict to a specific customer/supplier ID */
  partyId?: string;
  /** Specific transaction type filter */
  txType?: TransactionTypeFilter;
  /** Inclusive ISO date lower bound (YYYY-MM-DD) */
  fromDate?: string;
  /** Inclusive ISO date upper bound (YYYY-MM-DD) */
  toDate?: string;
}

export interface PartyTotals {
  balance: number;
  totalCredit: number;
  totalPaid: number;
  entryCount: number;
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalMatched: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
  startCursor: EntryCursor | null;
  endCursor: EntryCursor | null;
}

function toPaise(amount: number): number {
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
}

function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

/**
 * Deterministic descending comparator for ledger entries.
 * Tie-breaks identical entryDate values by document ID DESC so cursor pagination
 * never skips or duplicates records even when thousands share the same date.
 */
export function compareEntriesDesc(
  a: Pick<LedgerEntry, 'entryDate' | 'id'>,
  b: Pick<LedgerEntry, 'entryDate' | 'id'>
): number {
  const dateCmp = (b.entryDate || '').localeCompare(a.entryDate || '');
  if (dateCmp !== 0) return dateCmp;
  return (b.id || '').localeCompare(a.id || '');
}

/**
 * Cursor predicate matching Firestore orderBy('entryDate','desc'), orderBy(documentId(),'desc'), startAfter(cursor).
 */
export function isStrictlyAfterCursorDesc(
  entry: Pick<LedgerEntry, 'entryDate' | 'id'>,
  cursor: EntryCursor
): boolean {
  const dateCmp = (entry.entryDate || '').localeCompare(cursor.entryDate || '');
  if (dateCmp < 0) return true;
  if (dateCmp > 0) return false;
  return (entry.id || '').localeCompare(cursor.id || '') < 0;
}

/**
 * O(N + M) integer-paise balance map builder.
 * Replaces repeated O(N * M) scans so 5,000 customers x 50,000 entries computes in milliseconds.
 */
export function buildPartyBalanceMap(
  entries: LedgerEntry[],
  partyType: PartyType,
  parties: ReadonlyArray<Pick<Customer | Supplier, 'id' | 'openingBalance'>>
): Map<string, number> {
  const paiseMap = new Map<string, number>();
  for (const party of parties) {
    paiseMap.set(party.id, toPaise(party.openingBalance ?? 0));
  }

  const seenEntryIds = new Set<string>();
  for (const entry of entries) {
    if (entry.partyType !== partyType) continue;
    if (entry.id) {
      if (seenEntryIds.has(entry.id)) continue;
      seenEntryIds.add(entry.id);
    }
    const cur = paiseMap.get(entry.partyId);
    if (cur === undefined) continue;
    const amtPaise = toPaise(Number(entry.amount) || 0);
    if (partyType === 'customer') {
      paiseMap.set(entry.partyId, cur + (entry.entryType === 'udhaar' ? amtPaise : -amtPaise));
    } else {
      paiseMap.set(entry.partyId, cur + (entry.entryType === 'purchase' ? amtPaise : -amtPaise));
    }
  }

  const result = new Map<string, number>();
  for (const [id, balPaise] of paiseMap.entries()) {
    result.set(id, fromPaise(balPaise));
  }
  return result;
}

/**
 * Integer-paise sum of positive balances (receivable/payable totals with zero float drift).
 */
export function sumPositiveBalances(balances: Iterable<number>): number {
  let totalPaise = 0;
  for (const bal of balances) {
    const p = toPaise(bal);
    if (p > 0) totalPaise += p;
  }
  return fromPaise(totalPaise);
}

/**
 * Computes exact integer-paise totals for a single customer or supplier, deduplicating by entry ID.
 */
export function calculatePartyTotals(
  entries: LedgerEntry[],
  partyType: PartyType,
  partyId: string,
  openingBalance: number = 0
): PartyTotals {
  let creditPaise = 0;
  let paidPaise = 0;
  let entryCount = 0;
  const seen = new Set<string>();

  for (const entry of entries) {
    if (entry.partyType !== partyType || entry.partyId !== partyId) continue;
    if (entry.id) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
    }
    const amtPaise = toPaise(Number(entry.amount) || 0);
    entryCount += 1;
    if (entry.entryType === 'payment') {
      paidPaise += amtPaise;
    } else {
      creditPaise += amtPaise;
    }
  }

  const balancePaise = toPaise(openingBalance) + creditPaise - paidPaise;
  return {
    balance: fromPaise(balancePaise),
    totalCredit: fromPaise(creditPaise),
    totalPaid: fromPaise(paidPaise),
    entryCount,
  };
}

/**
 * Maps a UI transaction type filter to Firestore field constraints.
 */
export function txTypeFilterToConstraints(
  txType: TransactionTypeFilter | undefined
): { partyType?: PartyType; entryType?: EntryType } {
  switch (txType) {
    case 'udhaar':
      return { partyType: 'customer', entryType: 'udhaar' };
    case 'customer_payment':
      return { partyType: 'customer', entryType: 'payment' };
    case 'purchase':
      return { partyType: 'supplier', entryType: 'purchase' };
    case 'supplier_payment':
      return { partyType: 'supplier', entryType: 'payment' };
    default:
      return {};
  }
}

/**
 * Normalizes phone digits for tolerant matching (e.g., 0300-1234567 matches 03001234567 and +92 300 1234567).
 */
export function phoneMatchesQuery(phone: string, rawQuery: string): boolean {
  const qLower = rawQuery.trim().toLowerCase();
  if (!qLower) return false;
  if (phone.toLowerCase().includes(qLower)) return true;
  const qDigits = qLower.replace(/\D/g, '');
  if (qDigits.length < 4) return false;
  const pDigits = phone.replace(/\D/g, '');
  if (pDigits.includes(qDigits)) return true;
  const normQ = normalizePakistanPhone(rawQuery);
  const normP = normalizePakistanPhone(phone);
  return Boolean(normQ && normP && normP === normQ);
}

/**
 * Detects whether a search string looks like a Firestore transaction document ID
 * (no spaces, matches allowed ID pattern, typical generated prefix or exact existing ID).
 */
export function looksLikeTransactionId(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return false;
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) return false;
  if (/^(ent|demo_ent|tx|txn|tr)_/i.test(trimmed)) return true;
  // Exclude pure phone numbers / numeric strings from being mistaken for IDs unless prefixed
  if (/^\d+$/.test(trimmed)) return false;
  return trimmed.includes('_') || trimmed.length >= 16;
}

/**
 * Filters and deterministically sorts ledger entries in memory (used for offline IndexedDB search
 * and for verifying server-side results). Never mutates input arrays and deduplicates by entry ID.
 */
export function filterEntriesLocal(
  entries: LedgerEntry[],
  customers: Customer[],
  suppliers: Supplier[],
  filter: TransactionSearchFilter
): LedgerEntry[] {
  const exactId = (filter.entryId || '').trim();
  const textQuery = (filter.query || '').trim();
  const textLower = textQuery.toLowerCase();
  const txConstraints = txTypeFilterToConstraints(filter.txType);
  const requiredPartyType = txConstraints.partyType ?? filter.partyType;
  const requiredEntryType = txConstraints.entryType;
  const fromDate = (filter.fromDate || '').trim();
  const toDate = (filter.toDate || '').trim();

  const custMap = new Map<string, Customer>();
  for (const c of customers) custMap.set(c.id, c);
  const suppMap = new Map<string, Supplier>();
  for (const s of suppliers) suppMap.set(s.id, s);

  const seen = new Set<string>();
  const matched: LedgerEntry[] = [];

  for (const entry of entries) {
    if (entry.id) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
    }

    if (exactId && entry.id !== exactId) continue;
    if (requiredPartyType && entry.partyType !== requiredPartyType) continue;
    if (filter.partyId && entry.partyId !== filter.partyId) continue;
    if (requiredEntryType && entry.entryType !== requiredEntryType) continue;
    if (fromDate && entry.entryDate < fromDate) continue;
    if (toDate && entry.entryDate > toDate) continue;

    if (textLower && !exactId) {
      const idMatch = entry.id.toLowerCase() === textLower || entry.id.toLowerCase().includes(textLower);
      const noteMatch = (entry.note || '').toLowerCase().includes(textLower);
      const itemMatch =
        Array.isArray(entry.items) &&
        entry.items.some((it) => (it.name || '').toLowerCase().includes(textLower));

      let partyMatch = false;
      if (entry.partyType === 'customer') {
        const cust = custMap.get(entry.partyId);
        if (cust) {
          partyMatch =
            cust.name.toLowerCase().includes(textLower) ||
            cust.cnic.toLowerCase().includes(textLower) ||
            phoneMatchesQuery(cust.phone, textQuery);
        }
      } else {
        const supp = suppMap.get(entry.partyId);
        if (supp) {
          partyMatch =
            supp.name.toLowerCase().includes(textLower) ||
            supp.company.toLowerCase().includes(textLower) ||
            phoneMatchesQuery(supp.phone, textQuery);
        }
      }

      if (!idMatch && !noteMatch && !itemMatch && !partyMatch) continue;
    }

    matched.push(entry);
  }

  matched.sort(compareEntriesDesc);
  return matched;
}

/**
 * Slices a deterministically sorted list into a bounded page and returns start/end cursors.
 */
export function paginateSortedList<T extends { entryDate?: string; id: string }>(
  sortedItems: T[],
  pageIndex: number,
  pageSize: number = DEFAULT_HISTORY_PAGE_SIZE
): PaginatedResult<T> {
  const safeSize = Math.max(1, Math.min(200, Math.floor(pageSize)));
  const totalMatched = sortedItems.length;
  const totalPages = Math.max(1, Math.ceil(totalMatched / safeSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, Math.floor(pageIndex)));
  const start = safePage * safeSize;
  const items = sortedItems.slice(start, start + safeSize);

  const first = items[0];
  const last = items[items.length - 1];

  return {
    items,
    page: safePage,
    pageSize: safeSize,
    totalMatched,
    totalPages,
    hasPrev: safePage > 0,
    hasNext: safePage + 1 < totalPages,
    startCursor:
      first && typeof first.entryDate === 'string'
        ? { entryDate: first.entryDate, id: first.id }
        : null,
    endCursor:
      last && typeof last.entryDate === 'string'
        ? { entryDate: last.entryDate, id: last.id }
        : null,
  };
}

/**
 * Cursor-based pagination over a sorted descending entry array, simulating Firestore startAfter(entryDate, id).
 */
export function paginateEntriesByCursor(
  sortedEntries: LedgerEntry[],
  afterCursor: EntryCursor | null,
  pageSize: number = DEFAULT_HISTORY_PAGE_SIZE
): { items: LedgerEntry[]; hasNext: boolean; nextCursor: EntryCursor | null } {
  const safeSize = Math.max(1, Math.min(200, Math.floor(pageSize)));
  const slice: LedgerEntry[] = [];
  for (const entry of sortedEntries) {
    if (afterCursor && !isStrictlyAfterCursorDesc(entry, afterCursor)) continue;
    slice.push(entry);
    if (slice.length === safeSize + 1) break;
  }
  const hasNext = slice.length > safeSize;
  const items = hasNext ? slice.slice(0, safeSize) : slice;
  const last = items[items.length - 1];
  return {
    items,
    hasNext,
    nextCursor: hasNext && last ? { entryDate: last.entryDate, id: last.id } : null,
  };
}

/**
 * Paginates customer or supplier rows deterministically without any artificial total cap.
 */
export function paginateParties<T>(
  rows: T[],
  pageIndex: number,
  pageSize: number = DEFAULT_HISTORY_PAGE_SIZE
): {
  items: T[];
  page: number;
  totalPages: number;
  totalMatched: number;
  rangeStart: number;
  rangeEnd: number;
  hasPrev: boolean;
  hasNext: boolean;
} {
  const safeSize = Math.max(1, Math.min(200, Math.floor(pageSize)));
  const totalMatched = rows.length;
  const totalPages = Math.max(1, Math.ceil(totalMatched / safeSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, Math.floor(pageIndex)));
  const start = safePage * safeSize;
  const items = rows.slice(start, start + safeSize);
  return {
    items,
    page: safePage,
    totalPages,
    totalMatched,
    rangeStart: totalMatched === 0 ? 0 : start + 1,
    rangeEnd: start + items.length,
    hasPrev: safePage > 0,
    hasNext: safePage + 1 < totalPages,
  };
}
