import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Edit2,
  FileDown,
  HardDrive,
  MessageCircle,
  Plus,
  Printer,
  Search,
  Trash2,
  UserCheck,
  UserX,
} from 'lucide-react';
import {
  fetchEntriesPageFromCloud,
  fetchEntryByIdFromCloud,
  fetchPartyTotalsFromCloud,
} from '../lib/firestoreQueries';
import type {
  Customer,
  EntryType,
  LedgerEntry,
  PartyType,
  Supplier,
} from '../types/khata';
import {
  buildWhatsAppReminderUrl,
  formatDisplayDate,
  formatPKR,
} from '../utils/khata';
import {
  calculatePartyTotals,
  compareEntriesDesc,
  DEFAULT_HISTORY_PAGE_SIZE,
  HISTORY_PAGE_SIZE_OPTIONS,
  looksLikeTransactionId,
  paginateEntriesByCursor,
  type EntryCursor,
  type PartyTotals,
  type TransactionTypeFilter,
} from '../utils/ledgerQueries';

interface PartyDetailViewProps {
  uid?: string | null;
  isCloudOnline?: boolean;
  shopName: string;
  partyType: PartyType;
  party: Customer | Supplier;
  entries: LedgerEntry[];
  onBack: () => void;
  onAddEntry: (defaultType: EntryType) => void;
  onEditEntry: (entry: LedgerEntry) => void;
  onDeleteEntry: (entryId: string) => void;
  onEditParty: () => void;
  onToggleInactive: () => void;
  onDeleteParty: () => void;
  onExportSingleBackup: () => void;
  onMergeCloudRecords?: (payload: {
    entries?: LedgerEntry[];
    customers?: Customer[];
    suppliers?: Supplier[];
  }) => void;
}

interface CachedDetailPage {
  items: LedgerEntry[];
  hasNext: boolean;
  nextCursor: EntryCursor | null;
}

export const PartyDetailView: React.FC<PartyDetailViewProps> = ({
  uid = null,
  isCloudOnline = false,
  shopName,
  partyType,
  party,
  entries,
  onBack,
  onAddEntry,
  onEditEntry,
  onDeleteEntry,
  onEditParty,
  onToggleInactive,
  onDeleteParty,
  onExportSingleBackup,
  onMergeCloudRecords,
}) => {
  const [confirmDeleteParty, setConfirmDeleteParty] = useState(false);
  const [confirmDeleteEntryId, setConfirmDeleteEntryId] = useState<string | null>(null);

  const [txQuery, setTxQuery] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [txType, setTxType] = useState<TransactionTypeFilter>('all');
  const [pageSize, setPageSize] = useState<number>(DEFAULT_HISTORY_PAGE_SIZE);
  const [pageIndex, setPageIndex] = useState(0);

  const [cloudTotals, setCloudTotals] = useState<PartyTotals | null>(null);
  const [cloudItems, setCloudItems] = useState<LedgerEntry[] | null>(null);
  const [cloudHasNext, setCloudHasNext] = useState(false);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [historySource, setHistorySource] = useState<'cloud' | 'offline'>(
    isCloudOnline ? 'cloud' : 'offline'
  );
  const [indexNotice, setIndexNotice] = useState<string | null>(null);

  const cursorStackRef = useRef<Array<EntryCursor | null>>([null]);
  const pageCacheRef = useRef<Map<string, CachedDetailPage>>(new Map());

  const isCustomer = partyType === 'customer';

  // Deterministic, integer-paise, ID-deduplicated local entries & totals (used offline & for instant paint)
  const localPartyEntries = useMemo(() => {
    const q = txQuery.trim().toLowerCase();
    const list = entries
      .filter((e) => {
        if (e.partyType !== partyType || e.partyId !== party.id) return false;
        if (txType === 'udhaar' && e.entryType !== 'udhaar') return false;
        if (txType === 'purchase' && e.entryType !== 'purchase') return false;
        if ((txType === 'customer_payment' || txType === 'supplier_payment') && e.entryType !== 'payment') {
          return false;
        }
        if (fromDate && e.entryDate < fromDate) return false;
        if (toDate && e.entryDate > toDate) return false;
        if (q) {
          const idMatch = e.id.toLowerCase().includes(q);
          const noteMatch = (e.note || '').toLowerCase().includes(q);
          const itemMatch =
            Array.isArray(e.items) && e.items.some((it) => (it.name || '').toLowerCase().includes(q));
          if (!idMatch && !noteMatch && !itemMatch) return false;
        }
        return true;
      })
      .sort(compareEntriesDesc);
    return list;
  }, [entries, partyType, party.id, txQuery, fromDate, toDate, txType]);

  const localTotals = useMemo(
    () => calculatePartyTotals(entries, partyType, party.id, party.openingBalance ?? 0),
    [entries, partyType, party.id, party.openingBalance]
  );

  // Verify complete-history totals directly from Firestore aggregates when online
  useEffect(() => {
    if (!isCloudOnline || !uid) {
      setCloudTotals(null);
      return;
    }
    let cancelled = false;
    void fetchPartyTotalsFromCloud(uid, partyType, party.id, party.openingBalance ?? 0)
      .then((res) => {
        if (cancelled) return;
        if (!res.indexRequired) {
          setCloudTotals({
            balance: res.balance,
            totalCredit: res.totalCredit,
            totalPaid: res.totalPaid,
            entryCount: res.entryCount,
          });
        } else {
          setCloudTotals(null);
        }
      })
      .catch(() => {
        if (!cancelled) setCloudTotals(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isCloudOnline, uid, partyType, party.id, party.openingBalance, entries.length]);

  const filterKey = useMemo(
    () =>
      JSON.stringify([
        uid || 'local',
        isCloudOnline ? 'cloud' : 'offline',
        partyType,
        party.id,
        txQuery.trim(),
        fromDate,
        toDate,
        txType,
        pageSize,
      ]),
    [uid, isCloudOnline, partyType, party.id, txQuery, fromDate, toDate, txType, pageSize]
  );

  const loadPage = useCallback(
    async (targetPage: number, reset: boolean = false) => {
      if (reset) {
        cursorStackRef.current = [null];
        pageCacheRef.current.clear();
      }
      const cacheKey = `${filterKey}:${targetPage}`;
      const rawQ = txQuery.trim();
      setIndexNotice(null);

      // Use local deterministic pagination when offline or doing substring note/item search
      const useLocalSubstring = Boolean(rawQ && !looksLikeTransactionId(rawQ));
      if (!isCloudOnline || !uid || useLocalSubstring) {
        setCloudItems(null);
        setHistorySource('offline');
        setPageIndex(targetPage);
        return;
      }

      const cached = pageCacheRef.current.get(cacheKey);
      if (cached) {
        setCloudItems(cached.items);
        setCloudHasNext(cached.hasNext);
        setPageIndex(targetPage);
        setHistorySource('cloud');
        return;
      }

      setCloudLoading(true);
      try {
        if (rawQ && looksLikeTransactionId(rawQ)) {
          const single = await fetchEntryByIdFromCloud(uid, rawQ);
          if (single.entry && single.entry.partyType === partyType && single.entry.partyId === party.id) {
            onMergeCloudRecords?.({ entries: [single.entry] });
            setCloudItems([single.entry]);
            setCloudHasNext(false);
            setPageIndex(0);
            setHistorySource('cloud');
            return;
          }
          setCloudItems([]);
          setCloudHasNext(false);
          setPageIndex(0);
          setHistorySource('cloud');
          return;
        }

        const afterCursor = cursorStackRef.current[targetPage] ?? null;
        const res = await fetchEntriesPageFromCloud({
          uid,
          partyType,
          partyId: party.id,
          txType,
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          afterCursor,
          pageSize,
        });
        if (res.indexRequired) {
          setCloudItems(null);
          setHistorySource('offline');
          setIndexNotice(res.indexMessage || 'Composite index needed for server-side pagination.');
          setPageIndex(targetPage);
          return;
        }
        cursorStackRef.current[targetPage + 1] = res.nextCursor;
        setCloudItems(res.items);
        setCloudHasNext(res.hasNext);
        setPageIndex(targetPage);
        setHistorySource('cloud');
        pageCacheRef.current.set(cacheKey, {
          items: res.items,
          hasNext: res.hasNext,
          nextCursor: res.nextCursor,
        });
        if (res.items.length > 0) {
          onMergeCloudRecords?.({ entries: res.items });
        }
      } catch {
        setCloudItems(null);
        setHistorySource('offline');
        setPageIndex(targetPage);
      } finally {
        setCloudLoading(false);
      }
    },
    [
      filterKey,
      txQuery,
      isCloudOnline,
      uid,
      partyType,
      party.id,
      txType,
      fromDate,
      toDate,
      pageSize,
      onMergeCloudRecords,
    ]
  );

  useEffect(() => {
    void loadPage(0, true);
    // Reset/reload page 0 only when filter criteria or account changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  const localPaged = useMemo(() => {
    const start = pageIndex * pageSize;
    const slice = localPartyEntries.slice(start, start + pageSize);
    const hasNext = start + pageSize < localPartyEntries.length;
    return { items: slice, hasNext };
  }, [localPartyEntries, pageIndex, pageSize]);

  // Keep cursor stack aligned when falling back to local pagination
  useEffect(() => {
    if (cloudItems === null) {
      const prevCursor = cursorStackRef.current[pageIndex] ?? null;
      const res = paginateEntriesByCursor(localPartyEntries, prevCursor, pageSize);
      cursorStackRef.current[pageIndex + 1] = res.nextCursor;
    }
  }, [cloudItems, localPartyEntries, pageIndex, pageSize]);

  const displayedEntries = cloudItems !== null ? cloudItems : localPaged.items;
  const hasNextPage = cloudItems !== null ? cloudHasNext : localPaged.hasNext;
  const hasPrevPage = pageIndex > 0;

  // Prefer server-verified complete-history totals when online (and matching local if fresh write pending)
  const displayTotals =
    cloudTotals && cloudTotals.entryCount >= localTotals.entryCount ? cloudTotals : localTotals;

  const whatsappUrl = buildWhatsAppReminderUrl({
    phone: party.phone,
    partyName: party.name,
    balance: displayTotals.balance,
    shopName,
    partyType,
  });

  const handleEntryAddedOrEdited = () => {
    pageCacheRef.current.clear();
    cursorStackRef.current = [null];
  };

  return (
    <div className="space-y-6 print-sheet">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-[#3b4a44] hover:text-[#111815]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to {isCustomer ? 'customers' : 'suppliers'}</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onEditParty}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs font-medium text-[#22302a] hover:bg-[#f2f5f3]"
          >
            <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            onClick={onToggleInactive}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs font-medium text-[#22302a] hover:bg-[#f2f5f3]"
          >
            {party.isInactive ? (
              <>
                <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mark active</span>
              </>
            ) : (
              <>
                <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mark inactive</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onExportSingleBackup}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs font-medium text-[#22302a] hover:bg-[#f2f5f3]"
          >
            <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs font-medium text-[#22302a] hover:bg-[#f2f5f3]"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Print statement</span>
          </button>
          {!confirmDeleteParty ? (
            <button
              type="button"
              onClick={() => setConfirmDeleteParty(true)}
              aria-label={`Delete ${party.name}`}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#edd2cf] bg-white px-3 py-1.5 text-xs font-medium text-[#b91c1c] hover:bg-[#fdf2f2]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Delete</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5 rounded-lg border border-[#edd2cf] bg-[#fdf2f2] px-2.5 py-1">
              <span className="text-xs font-medium text-[#9f2719]">Move to trash?</span>
              <button
                type="button"
                onClick={() => {
                  onDeleteParty();
                  onBack();
                }}
                className="cursor-pointer rounded bg-[#b91c1c] px-2 py-0.5 text-xs font-semibold text-white"
              >
                Yes
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteParty(false)}
                className="cursor-pointer rounded bg-white px-2 py-0.5 text-xs text-[#3b4a44]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Print-only shop statement header */}
      <div className="print-only border-b border-black pb-4">
        <div className="flex items-end justify-between">
          <div>
            <h1 className="text-2xl font-bold">{shopName}</h1>
            <p className="text-xs text-neutral-600">
              {isCustomer ? 'Customer Account Statement' : 'Supplier Account Statement'}
            </p>
          </div>
          <p className="text-xs text-neutral-600">
            Printed {new Date().toLocaleDateString('en-PK')}
          </p>
        </div>
      </div>

      {/* Party Summary Card */}
      <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#111815]">
              {party.name}
              {party.isInactive && (
                <span className="ml-2 text-sm font-normal text-[#64736c]">· Inactive</span>
              )}
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#5d6c65]">
              {party.phone && <span className="font-mono">{party.phone}</span>}
              {isCustomer && (party as Customer).cnic && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">CNIC {(party as Customer).cnic}</span>
                </>
              )}
              {isCustomer && (party as Customer).address && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{(party as Customer).address}</span>
                </>
              )}
              {!isCustomer && (party as Supplier).company && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{(party as Supplier).company}</span>
                </>
              )}
            </div>
            {party.notes && <p className="mt-2 text-sm text-[#4f5e58]">{party.notes}</p>}
          </div>

          <div className="text-left sm:text-right">
            <p className="text-xs font-medium text-[#5d6c65]">
              {displayTotals.balance > 0
                ? isCustomer
                  ? 'Pending udhaar (Lena)'
                  : 'Pending balance (Dena)'
                : displayTotals.balance < 0
                  ? 'Advance balance'
                  : 'Account settled'}
            </p>
            <p
              className={`mt-1 font-mono text-3xl font-bold tabular-nums ${
                displayTotals.balance > 0
                  ? isCustomer
                    ? 'text-[#b91c1c]'
                    : 'text-[#b45309]'
                  : 'text-[#196144]'
              }`}
            >
              {formatPKR(Math.abs(displayTotals.balance))}
            </p>
            <p className="mt-1 font-mono text-[11px] tabular-nums text-[#64736c]">
              {isCustomer ? 'Total udhaar' : 'Total maal'} {formatPKR(displayTotals.totalCredit)} · Paid{' '}
              {formatPKR(displayTotals.totalPaid)}
              {typeof party.openingBalance === 'number' && party.openingBalance !== 0
                ? ` · Opening ${formatPKR(party.openingBalance)}`
                : ''}
            </p>
          </div>
        </div>

        <div className="no-print mt-5 flex flex-wrap items-center gap-2.5 border-t border-[#eef2ef] pt-4">
          <button
            type="button"
            onClick={() => {
              handleEntryAddedOrEdited();
              onAddEntry(isCustomer ? 'udhaar' : 'purchase');
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#b91c1c] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#991b1b]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isCustomer ? 'Give udhaar' : 'Add maal bill'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              handleEntryAddedOrEdited();
              onAddEntry('payment');
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#144d36]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isCustomer ? 'Record payment received' : 'Record payment paid'}</span>
          </button>

          {whatsappUrl && (
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#c9d6cf] bg-white px-4 py-2 text-xs font-semibold text-[#196144] transition-colors hover:bg-[#edf3f0]"
            >
              <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>WhatsApp reminder</span>
            </a>
          )}
        </div>
      </section>

      {/* Ledger Entries Table with Cursor Pagination & Filters */}
      <section className="rounded-xl border border-[#e3e8e5] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#eef2ef] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-[#111815]">Transaction history</h2>
            <span className="no-print inline-flex items-center gap-1 text-[11px] text-[#64736c]">
              {historySource === 'cloud' ? (
                <>
                  <Cloud className="h-3 w-3 text-[#196144]" aria-hidden="true" />
                  <span>Cloud</span>
                </>
              ) : (
                <>
                  <HardDrive className="h-3 w-3 text-[#b45309]" aria-hidden="true" />
                  <span>Local device cache</span>
                </>
              )}
            </span>
          </div>
          <span className="text-xs text-[#64736c]">
            {displayTotals.entryCount.toLocaleString('en-PK')} total entr
            {displayTotals.entryCount === 1 ? 'y' : 'ies'}
          </span>
        </div>

        {/* Compact Filter Bar */}
        <div className="no-print grid grid-cols-1 gap-2 border-b border-[#eef2ef] bg-[#fafcfb] px-5 py-2.5 sm:grid-cols-12">
          <div className="relative sm:col-span-4">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#73837c]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={txQuery}
              onChange={(e) => setTxQuery(e.target.value)}
              placeholder="Transaction ID or note..."
              aria-label="Filter transactions by ID or note"
              className="w-full rounded-lg border border-[#d4ddd8] bg-white py-1.5 pr-2.5 pl-8 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none"
            />
          </div>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            aria-label="From date"
            className="rounded-lg border border-[#d4ddd8] bg-white px-2.5 py-1.5 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none sm:col-span-3"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            aria-label="To date"
            className="rounded-lg border border-[#d4ddd8] bg-white px-2.5 py-1.5 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none sm:col-span-3"
          />
          <select
            value={txType}
            onChange={(e) => setTxType(e.target.value as TransactionTypeFilter)}
            aria-label="Filter entry type"
            className="rounded-lg border border-[#d4ddd8] bg-white px-2 py-1.5 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none sm:col-span-2"
          >
            <option value="all">All types</option>
            {isCustomer ? (
              <>
                <option value="udhaar">Udhaar</option>
                <option value="customer_payment">Received</option>
              </>
            ) : (
              <>
                <option value="purchase">Maal bill</option>
                <option value="supplier_payment">Paid</option>
              </>
            )}
          </select>
        </div>

        {indexNotice && (
          <p className="no-print border-b border-[#eef2ef] bg-[#fffaf0] px-5 py-2 text-[11px] text-[#5c4311]">
            {indexNotice}
          </p>
        )}

        {cloudLoading ? (
          <p className="px-5 py-10 text-center text-sm text-[#5d6c65]">Loading entries...</p>
        ) : displayedEntries.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-[#5d6c65]">
            No matching entries found for {party.name}.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#eef2ef] text-xs font-medium text-[#64736c]">
                  <th className="px-5 py-2.5">Date / ID</th>
                  <th className="px-5 py-2.5">Details & saman list</th>
                  <th className="px-5 py-2.5">Type</th>
                  <th className="px-5 py-2.5 text-right">Amount</th>
                  <th className="no-print w-24 px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f1f4f2]">
                {displayedEntries.map((entry) => {
                  const isPayment = entry.entryType === 'payment';
                  return (
                    <tr key={entry.id} className="align-top">
                      <td className="px-5 py-3.5 font-mono text-xs whitespace-nowrap text-[#4f5e58]">
                        <div>{formatDisplayDate(entry.entryDate)}</div>
                        <div className="mt-0.5 text-[10px] text-[#7c8b84]">{entry.id}</div>
                      </td>
                      <td className="px-5 py-3.5">
                        {entry.items && entry.items.length > 0 && (
                          <ul className="space-y-0.5 text-xs text-[#26352f]">
                            {entry.items.map((item, idx) => (
                              <li key={idx} className="font-mono tabular-nums">
                                {item.name} — {item.qty} × {formatPKR(item.rate)} ={' '}
                                {formatPKR(item.qty * item.rate)}
                              </li>
                            ))}
                          </ul>
                        )}
                        {entry.note ? (
                          <p className="mt-1 text-xs text-[#5d6c65]">{entry.note}</p>
                        ) : entry.items.length === 0 ? (
                          <span className="text-xs text-[#8a9992]">—</span>
                        ) : null}
                      </td>
                      <td className="px-5 py-3.5 text-xs font-medium whitespace-nowrap text-[#3b4a44]">
                        {entry.entryType === 'udhaar'
                          ? 'Udhaar'
                          : entry.entryType === 'purchase'
                            ? 'Maal bill'
                            : isCustomer
                              ? 'Received'
                              : 'Paid'}
                      </td>
                      <td
                        className={`px-5 py-3.5 text-right font-mono font-semibold whitespace-nowrap tabular-nums ${
                          isPayment ? 'text-[#196144]' : 'text-[#b91c1c]'
                        }`}
                      >
                        {isPayment ? '-' : '+'}
                        {formatPKR(entry.amount)}
                      </td>
                      <td className="no-print px-4 py-3.5 text-right">
                        {confirmDeleteEntryId === entry.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                handleEntryAddedOrEdited();
                                onDeleteEntry(entry.id);
                                setConfirmDeleteEntryId(null);
                              }}
                              className="cursor-pointer rounded bg-[#b91c1c] px-1.5 py-0.5 text-[11px] font-semibold text-white"
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteEntryId(null)}
                              className="cursor-pointer rounded bg-[#edf1ef] px-1.5 py-0.5 text-[11px] text-[#3b4a44]"
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                handleEntryAddedOrEdited();
                                onEditEntry(entry);
                              }}
                              aria-label="Edit entry"
                              className="cursor-pointer rounded p-1 text-[#64736c] hover:bg-[#edf1ef] hover:text-[#111815]"
                            >
                              <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteEntryId(entry.id)}
                              aria-label="Delete entry"
                              className="cursor-pointer rounded p-1 text-[#64736c] hover:bg-[#fdf2f2] hover:text-[#b91c1c]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {(hasPrevPage || hasNextPage || displayTotals.entryCount > HISTORY_PAGE_SIZE_OPTIONS[0]) && (
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-t border-[#eef2ef] px-5 py-3 text-xs text-[#5d6c65]">
            <div className="flex items-center gap-2">
              <span>Page {pageIndex + 1}</span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                aria-label="Entries per page"
                className="rounded border border-[#d4ddd8] bg-white px-2 py-0.5 text-[11px] text-[#17211d] focus:border-[#196144] focus:outline-none"
              >
                {HISTORY_PAGE_SIZE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt} / page
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!hasPrevPage || cloudLoading}
                onClick={() => void loadPage(pageIndex - 1)}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#d4ddd8] bg-white px-2.5 py-1 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                disabled={!hasNextPage || cloudLoading}
                onClick={() => void loadPage(pageIndex + 1)}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#d4ddd8] bg-white px-2.5 py-1 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </section>

      <div className="print-only pt-10 text-xs text-neutral-600">
        <div className="flex items-center justify-between border-t border-neutral-300 pt-3">
          <span>Signature ({shopName})</span>
          <span>Customer / Supplier Signature</span>
        </div>
      </div>
    </div>
  );
};
