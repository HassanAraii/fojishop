import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Cloud, HardDrive, Search, X } from 'lucide-react';
import {
  fetchEntriesPageFromCloud,
  fetchEntryByIdFromCloud,
  fetchPartiesByExactPhoneFromCloud,
} from '../lib/firestoreQueries';
import type { Customer, LedgerEntry, PartyType, Supplier } from '../types/khata';
import { formatDisplayDate, formatPKR } from '../utils/khata';
import {
  DEFAULT_HISTORY_PAGE_SIZE,
  filterEntriesLocal,
  HISTORY_PAGE_SIZE_OPTIONS,
  looksLikeTransactionId,
  paginateEntriesByCursor,
  phoneMatchesQuery,
  type EntryCursor,
  type TransactionTypeFilter,
} from '../utils/ledgerQueries';

interface TransactionSearchPanelProps {
  uid: string | null;
  isCloudOnline: boolean;
  customers: Customer[];
  suppliers: Supplier[];
  entries: LedgerEntry[];
  onSelectParty: (partyType: PartyType, partyId: string) => void;
  onMergeCloudRecords?: (payload: {
    entries?: LedgerEntry[];
    customers?: Customer[];
    suppliers?: Supplier[];
  }) => void;
  onClose: () => void;
}

interface CachedPage {
  items: LedgerEntry[];
  hasNext: boolean;
  nextCursor: EntryCursor | null;
}

export const TransactionSearchPanel: React.FC<TransactionSearchPanelProps> = ({
  uid,
  isCloudOnline,
  customers,
  suppliers,
  entries,
  onSelectParty,
  onMergeCloudRecords,
  onClose,
}) => {
  const [queryText, setQueryText] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [txType, setTxType] = useState<TransactionTypeFilter>('all');
  const [pageSize, setPageSize] = useState<number>(DEFAULT_HISTORY_PAGE_SIZE);

  const [appliedFilter, setAppliedFilter] = useState<{
    queryText: string;
    fromDate: string;
    toDate: string;
    txType: TransactionTypeFilter;
    pageSize: number;
  }>({
    queryText: '',
    fromDate: '',
    toDate: '',
    txType: 'all',
    pageSize: DEFAULT_HISTORY_PAGE_SIZE,
  });

  const [pageIndex, setPageIndex] = useState(0);
  const [items, setItems] = useState<LedgerEntry[]>([]);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sourceLabel, setSourceLabel] = useState<'cloud' | 'offline'>(
    isCloudOnline ? 'cloud' : 'offline'
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [lastReads, setLastReads] = useState<number | null>(null);

  const cursorStackRef = useRef<Array<EntryCursor | null>>([null]);
  const pageCacheRef = useRef<Map<string, CachedPage>>(new Map());

  const custMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const suppMap = useMemo(() => new Map(suppliers.map((s) => [s.id, s])), [suppliers]);

  const filterKey = useMemo(
    () =>
      JSON.stringify([
        uid || 'local',
        isCloudOnline ? 'cloud' : 'offline',
        appliedFilter.queryText,
        appliedFilter.fromDate,
        appliedFilter.toDate,
        appliedFilter.txType,
        appliedFilter.pageSize,
      ]),
    [uid, isCloudOnline, appliedFilter]
  );

  const runPage = useCallback(
    async (targetPage: number, forceReset: boolean = false) => {
      if (forceReset) {
        cursorStackRef.current = [null];
        pageCacheRef.current.clear();
      }
      const cacheKey = `${filterKey}:${targetPage}`;
      const cached = pageCacheRef.current.get(cacheKey);
      if (cached) {
        setItems(cached.items);
        setHasNext(cached.hasNext);
        setPageIndex(targetPage);
        setLastReads(0);
        return;
      }

      const rawQ = appliedFilter.queryText.trim();
      setNotice(null);

      // Offline / local mode: deterministic local IndexedDB search + cursor pagination
      if (!isCloudOnline || !uid) {
        const matched = filterEntriesLocal(entries, customers, suppliers, {
          query: rawQ || undefined,
          fromDate: appliedFilter.fromDate || undefined,
          toDate: appliedFilter.toDate || undefined,
          txType: appliedFilter.txType,
        });
        const afterCursor = cursorStackRef.current[targetPage] ?? null;
        const pageRes = paginateEntriesByCursor(matched, afterCursor, appliedFilter.pageSize);
        cursorStackRef.current[targetPage + 1] = pageRes.nextCursor;
        setItems(pageRes.items);
        setHasNext(pageRes.hasNext);
        setPageIndex(targetPage);
        setSourceLabel('offline');
        setLastReads(null);
        pageCacheRef.current.set(cacheKey, pageRes);
        return;
      }

      setLoading(true);
      try {
        // 1. Exact Transaction ID lookup directly in Firestore (1 read!)
        if (rawQ && looksLikeTransactionId(rawQ)) {
          const single = await fetchEntryByIdFromCloud(uid, rawQ);
          setLastReads(single.readsUsed);
          setSourceLabel('cloud');
          if (single.entry) {
            onMergeCloudRecords?.({
              entries: [single.entry],
              customers:
                single.party && single.entry.partyType === 'customer'
                  ? [single.party as Customer]
                  : undefined,
              suppliers:
                single.party && single.entry.partyType === 'supplier'
                  ? [single.party as Supplier]
                  : undefined,
            });
            setItems([single.entry]);
            setHasNext(false);
            setPageIndex(0);
            setNotice('Exact Transaction ID loaded directly from Firestore.');
            return;
          }
          // Fall through if user typed something with underscore that wasn't an exact entry ID
        }

        // 2. If text query matches a party name/phone, resolve exact party ID directly from cloud/local
        if (rawQ) {
          let matchingCusts = customers.filter(
            (c) =>
              c.name.toLowerCase().includes(rawQ.toLowerCase()) ||
              c.cnic.toLowerCase().includes(rawQ.toLowerCase()) ||
              phoneMatchesQuery(c.phone, rawQ)
          );
          let matchingSupps = suppliers.filter(
            (s) =>
              s.name.toLowerCase().includes(rawQ.toLowerCase()) ||
              s.company.toLowerCase().includes(rawQ.toLowerCase()) ||
              phoneMatchesQuery(s.phone, rawQ)
          );

          // If not in local list and looks like a phone number, query Firestore exact phone
          const digitsOnly = rawQ.replace(/\D/g, '');
          if (matchingCusts.length === 0 && matchingSupps.length === 0 && digitsOnly.length >= 7) {
            const [cCloud, sCloud] = await Promise.all([
              fetchPartiesByExactPhoneFromCloud(uid, 'customer', rawQ),
              fetchPartiesByExactPhoneFromCloud(uid, 'supplier', rawQ),
            ]);
            if (cCloud.parties.length > 0) {
              matchingCusts = cCloud.parties as Customer[];
              onMergeCloudRecords?.({ customers: matchingCusts });
            }
            if (sCloud.parties.length > 0) {
              matchingSupps = sCloud.parties as Supplier[];
              onMergeCloudRecords?.({ suppliers: matchingSupps });
            }
          }

          // When text resolves to a single customer or supplier, query THAT party's full history on Firestore
          const totalPartyMatches = matchingCusts.length + matchingSupps.length;
          if (totalPartyMatches === 1) {
            const targetType: PartyType = matchingCusts.length === 1 ? 'customer' : 'supplier';
            const targetId = matchingCusts.length === 1 ? matchingCusts[0].id : matchingSupps[0].id;
            const afterCursor = cursorStackRef.current[targetPage] ?? null;
            const cloudRes = await fetchEntriesPageFromCloud({
              uid,
              partyType: targetType,
              partyId: targetId,
              txType: appliedFilter.txType,
              fromDate: appliedFilter.fromDate || undefined,
              toDate: appliedFilter.toDate || undefined,
              afterCursor,
              pageSize: appliedFilter.pageSize,
            });
            if (cloudRes.indexRequired) {
              setNotice(cloudRes.indexMessage || 'Composite index required for this filter.');
              const localMatched = filterEntriesLocal(entries, customers, suppliers, {
                query: rawQ,
                fromDate: appliedFilter.fromDate || undefined,
                toDate: appliedFilter.toDate || undefined,
                txType: appliedFilter.txType,
              });
              const localPage = paginateEntriesByCursor(
                localMatched,
                afterCursor,
                appliedFilter.pageSize
              );
              cursorStackRef.current[targetPage + 1] = localPage.nextCursor;
              setItems(localPage.items);
              setHasNext(localPage.hasNext);
              setPageIndex(targetPage);
              setSourceLabel('offline');
              setLastReads(null);
              return;
            }
            cursorStackRef.current[targetPage + 1] = cloudRes.nextCursor;
            setItems(cloudRes.items);
            setHasNext(cloudRes.hasNext);
            setPageIndex(targetPage);
            setSourceLabel('cloud');
            setLastReads(cloudRes.readsUsed);
            if (cloudRes.items.length > 0) {
              onMergeCloudRecords?.({ entries: cloudRes.items });
            }
            pageCacheRef.current.set(cacheKey, {
              items: cloudRes.items,
              hasNext: cloudRes.hasNext,
              nextCursor: cloudRes.nextCursor,
            });
            return;
          }

          // Broad text search (notes / item names / multiple matching names): search cached IndexedDB records honestly
          const localMatched = filterEntriesLocal(entries, customers, suppliers, {
            query: rawQ,
            fromDate: appliedFilter.fromDate || undefined,
            toDate: appliedFilter.toDate || undefined,
            txType: appliedFilter.txType,
          });
          const afterCursor = cursorStackRef.current[targetPage] ?? null;
          const localPage = paginateEntriesByCursor(
            localMatched,
            afterCursor,
            appliedFilter.pageSize
          );
          cursorStackRef.current[targetPage + 1] = localPage.nextCursor;
          setItems(localPage.items);
          setHasNext(localPage.hasNext);
          setPageIndex(targetPage);
          setSourceLabel('offline');
          setLastReads(null);
          setNotice(
            totalPartyMatches > 1
              ? `Matched ${totalPartyMatches} accounts — showing cached device results. Enter a fuller name, phone, or exact Transaction ID for direct Firestore search.`
              : 'Showing cached device matches for note/text search. For direct Firestore lookup, enter an exact Transaction ID, account name, phone, or date range.'
          );
          pageCacheRef.current.set(cacheKey, localPage);
          return;
        }

        // 3. No text query: direct Firestore cursor-paginated history query (date range + tx type)
        const afterCursor = cursorStackRef.current[targetPage] ?? null;
        const cloudRes = await fetchEntriesPageFromCloud({
          uid,
          txType: appliedFilter.txType,
          fromDate: appliedFilter.fromDate || undefined,
          toDate: appliedFilter.toDate || undefined,
          afterCursor,
          pageSize: appliedFilter.pageSize,
        });
        if (cloudRes.indexRequired) {
          setNotice(cloudRes.indexMessage || 'Composite index required for this filter.');
          const localMatched = filterEntriesLocal(entries, customers, suppliers, {
            fromDate: appliedFilter.fromDate || undefined,
            toDate: appliedFilter.toDate || undefined,
            txType: appliedFilter.txType,
          });
          const localPage = paginateEntriesByCursor(
            localMatched,
            afterCursor,
            appliedFilter.pageSize
          );
          cursorStackRef.current[targetPage + 1] = localPage.nextCursor;
          setItems(localPage.items);
          setHasNext(localPage.hasNext);
          setPageIndex(targetPage);
          setSourceLabel('offline');
          setLastReads(null);
          return;
        }

        cursorStackRef.current[targetPage + 1] = cloudRes.nextCursor;
        setItems(cloudRes.items);
        setHasNext(cloudRes.hasNext);
        setPageIndex(targetPage);
        setSourceLabel('cloud');
        setLastReads(cloudRes.readsUsed);
        if (cloudRes.items.length > 0) {
          onMergeCloudRecords?.({ entries: cloudRes.items });
        }
        pageCacheRef.current.set(cacheKey, {
          items: cloudRes.items,
          hasNext: cloudRes.hasNext,
          nextCursor: cloudRes.nextCursor,
        });
      } catch {
        // Safe graceful fallback to local cache without lying about completeness
        const localMatched = filterEntriesLocal(entries, customers, suppliers, {
          query: rawQ || undefined,
          fromDate: appliedFilter.fromDate || undefined,
          toDate: appliedFilter.toDate || undefined,
          txType: appliedFilter.txType,
        });
        const afterCursor = cursorStackRef.current[targetPage] ?? null;
        const localPage = paginateEntriesByCursor(localMatched, afterCursor, appliedFilter.pageSize);
        cursorStackRef.current[targetPage + 1] = localPage.nextCursor;
        setItems(localPage.items);
        setHasNext(localPage.hasNext);
        setPageIndex(targetPage);
        setSourceLabel('offline');
        setLastReads(null);
        setNotice(
          'Could not reach Firestore for this search. Showing only records saved on this device.'
        );
      } finally {
        setLoading(false);
      }
    },
    [appliedFilter, filterKey, isCloudOnline, uid, entries, customers, suppliers, onMergeCloudRecords]
  );

  useEffect(() => {
    void runPage(0, true);
    // Only reset/re-run when filterKey changes (not on every unrelated parent render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedFilter({ queryText, fromDate, toDate, txType, pageSize });
  };

  const handleClear = () => {
    setQueryText('');
    setFromDate('');
    setToDate('');
    setTxType('all');
    setPageSize(DEFAULT_HISTORY_PAGE_SIZE);
    setAppliedFilter({
      queryText: '',
      fromDate: '',
      toDate: '',
      txType: 'all',
      pageSize: DEFAULT_HISTORY_PAGE_SIZE,
    });
  };

  return (
    <div className="border-b border-[#eef2ef] bg-[#fafcfb] px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xs font-semibold text-[#111815]">Search historical transactions</h2>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5d6c65]">
            {sourceLabel === 'cloud' ? (
              <>
                <Cloud className="h-3 w-3 text-[#196144]" aria-hidden="true" />
                <span>Cloud search (Firestore)</span>
              </>
            ) : (
              <>
                <HardDrive className="h-3 w-3 text-[#b45309]" aria-hidden="true" />
                <span>Offline search (saved on this device)</span>
              </>
            )}
            {lastReads !== null && (
              <span className="font-mono text-[#73837c]">
                · {lastReads} {lastReads === 1 ? 'read' : 'reads'}
              </span>
            )}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close transaction search"
          className="cursor-pointer rounded p-1 text-[#64736c] hover:bg-[#e8eeea] hover:text-[#111815]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-12">
        <div className="relative sm:col-span-4">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#73837c]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Transaction ID, name, or phone..."
            aria-label="Search transactions by ID, name, or phone"
            className="w-full rounded-lg border border-[#d4ddd8] bg-white py-1.5 pr-2.5 pl-8 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none"
          />
        </div>

        <input
          type="date"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          aria-label="From date"
          className="rounded-lg border border-[#d4ddd8] bg-white px-2.5 py-1.5 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none sm:col-span-2"
        />

        <input
          type="date"
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
          aria-label="To date"
          className="rounded-lg border border-[#d4ddd8] bg-white px-2.5 py-1.5 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none sm:col-span-2"
        />

        <select
          value={txType}
          onChange={(e) => setTxType(e.target.value as TransactionTypeFilter)}
          aria-label="Transaction type"
          className="rounded-lg border border-[#d4ddd8] bg-white px-2 py-1.5 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none sm:col-span-2"
        >
          <option value="all">All types</option>
          <option value="udhaar">Customer credit</option>
          <option value="customer_payment">Customer payment</option>
          <option value="purchase">Supplier purchase</option>
          <option value="supplier_payment">Supplier payment</option>
        </select>

        <div className="flex items-center gap-1.5 sm:col-span-2">
          <button
            type="submit"
            disabled={loading}
            className="flex-1 cursor-pointer rounded-lg bg-[#196144] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#144d36] disabled:opacity-60"
          >
            {loading ? '...' : 'Search'}
          </button>
          <button
            type="button"
            onClick={handleClear}
            className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-2 py-1.5 text-xs text-[#3b4a44] hover:bg-[#f2f5f3]"
          >
            Clear
          </button>
        </div>
      </form>

      {notice && (
        <p className="mt-2 rounded-lg border border-[#e7d6b1] bg-[#fffaf0] px-3 py-1.5 text-[11px] text-[#5c4311]">
          {notice}
        </p>
      )}

      {sourceLabel === 'offline' && !notice && (
        <p className="mt-2 text-[11px] text-[#64736c]">
          Offline results only cover records saved on this device and may not include uncached older cloud entries.
        </p>
      )}

      <div className="mt-3 overflow-x-auto rounded-lg border border-[#e3e8e5] bg-white">
        {loading ? (
          <p className="px-4 py-6 text-center text-xs text-[#64736c]">Searching...</p>
        ) : items.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-[#64736c]">
            No matching transactions on this page.
          </p>
        ) : (
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#eef2ef] text-[11px] font-medium text-[#64736c]">
                <th className="px-3.5 py-2">Date / ID</th>
                <th className="px-3.5 py-2">Account</th>
                <th className="px-3.5 py-2">Type</th>
                <th className="hidden px-3.5 py-2 sm:table-cell">Note</th>
                <th className="px-3.5 py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f1f4f2]">
              {items.map((entry) => {
                const party =
                  entry.partyType === 'customer'
                    ? custMap.get(entry.partyId)
                    : suppMap.get(entry.partyId);
                const typeLabel =
                  entry.entryType === 'udhaar'
                    ? 'Udhaar'
                    : entry.entryType === 'purchase'
                      ? 'Maal bill'
                      : entry.partyType === 'customer'
                        ? 'Received'
                        : 'Paid';
                const isPayment = entry.entryType === 'payment';

                return (
                  <tr
                    key={entry.id}
                    onClick={() => onSelectParty(entry.partyType, entry.partyId)}
                    className="cursor-pointer transition-colors hover:bg-[#f7faf8]"
                  >
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <div className="font-mono text-[#17211d]">
                        {formatDisplayDate(entry.entryDate)}
                      </div>
                      <div className="font-mono text-[10px] text-[#73837c]">{entry.id}</div>
                    </td>
                    <td className="px-3.5 py-2.5">
                      <div className="font-medium text-[#17211d]">
                        {party?.name || (entry.partyType === 'customer' ? 'Customer' : 'Supplier')}
                      </div>
                      {party?.phone && (
                        <div className="font-mono text-[10px] text-[#64736c]">{party.phone}</div>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap text-[#3b4a44]">{typeLabel}</td>
                    <td className="hidden max-w-[200px] truncate px-3.5 py-2.5 text-[#5d6c65] sm:table-cell">
                      {entry.note ||
                        (entry.items?.length ? `${entry.items.length} item(s)` : '—')}
                    </td>
                    <td
                      className={`px-3.5 py-2.5 text-right font-mono font-semibold whitespace-nowrap tabular-nums ${
                        isPayment ? 'text-[#196144]' : 'text-[#b91c1c]'
                      }`}
                    >
                      {isPayment ? '-' : '+'}
                      {formatPKR(entry.amount)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Cursor Pagination Controls */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#5d6c65]">
        <div className="flex items-center gap-2">
          <span>Page {pageIndex + 1}</span>
          <select
            value={pageSize}
            onChange={(e) => {
              const nextSize = Number(e.target.value);
              setPageSize(nextSize);
              setAppliedFilter((prev) => ({ ...prev, pageSize: nextSize }));
            }}
            aria-label="Rows per page"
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
            disabled={pageIndex === 0 || loading}
            onClick={() => void runPage(pageIndex - 1)}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#d4ddd8] bg-white px-2.5 py-1 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Previous</span>
          </button>
          <button
            type="button"
            disabled={!hasNext || loading}
            onClick={() => void runPage(pageIndex + 1)}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#d4ddd8] bg-white px-2.5 py-1 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <span>Next</span>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};
