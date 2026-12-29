import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Search, Trash2 } from 'lucide-react';
import type { Customer, LedgerEntry, PartyType, Supplier } from '../types/khata';
import { formatPKR } from '../utils/khata';
import {
  buildPartyBalanceMap,
  DEFAULT_HISTORY_PAGE_SIZE,
  HISTORY_PAGE_SIZE_OPTIONS,
  paginateParties,
  phoneMatchesQuery,
  sumPositiveBalances,
} from '../utils/ledgerQueries';
import { TransactionSearchPanel } from './TransactionSearchPanel';

interface PartyListViewProps {
  uid: string | null;
  isCloudOnline: boolean;
  partyType: PartyType;
  customers: Customer[];
  suppliers: Supplier[];
  entries: LedgerEntry[];
  trashCount: number;
  onAddParty: () => void;
  onOpenTrash: () => void;
  onSelectParty: (partyId: string) => void;
  onSelectTransactionParty?: (partyType: PartyType, partyId: string) => void;
  onMergeCloudRecords?: (payload: {
    entries?: LedgerEntry[];
    customers?: Customer[];
    suppliers?: Supplier[];
  }) => void;
  cloudTotalCount?: number | null;
  pendingCount?: number;
}

type FilterMode = 'all' | 'pending' | 'settled' | 'inactive';

export const PartyListView: React.FC<PartyListViewProps> = ({
  uid,
  isCloudOnline,
  partyType,
  customers,
  suppliers,
  entries,
  trashCount,
  onAddParty,
  onOpenTrash,
  onSelectParty,
  onSelectTransactionParty,
  onMergeCloudRecords,
  cloudTotalCount = null,
  pendingCount = 0,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_HISTORY_PAGE_SIZE);
  const [showTxSearch, setShowTxSearch] = useState(false);

  const isCustomer = partyType === 'customer';
  const list = isCustomer ? customers : suppliers;

  // O(N + M) integer-paise balance map (fast even with 5,000+ accounts & 50,000+ entries)
  const balanceMap = useMemo(
    () => buildPartyBalanceMap(entries, partyType, list),
    [entries, partyType, list]
  );

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list
      .map((party) => ({
        party,
        balance: balanceMap.get(party.id) ?? (party.openingBalance ?? 0),
      }))
      .filter(({ party, balance }) => {
        if (filter === 'pending' && (balance <= 0 || party.isInactive)) return false;
        if (filter === 'settled' && (balance !== 0 || party.isInactive)) return false;
        if (filter === 'inactive' && !party.isInactive) return false;
        if (filter === 'all' && party.isInactive) return false;

        if (!q) return true;
        const extra = isCustomer
          ? `${(party as Customer).cnic} ${(party as Customer).address}`
          : (party as Supplier).company;
        return (
          party.name.toLowerCase().includes(q) ||
          phoneMatchesQuery(party.phone, search) ||
          extra.toLowerCase().includes(q)
        );
      });
  }, [list, balanceMap, filter, search, isCustomer]);

  useEffect(() => {
    setPageIndex(0);
  }, [search, filter, partyType, pageSize]);

  const totalBalance = useMemo(
    () => sumPositiveBalances(rows.map((r) => r.balance)),
    [rows]
  );

  const paged = useMemo(
    () => paginateParties(rows, pageIndex, pageSize),
    [rows, pageIndex, pageSize]
  );

  return (
    <section className="rounded-xl border border-[#e3e8e5] bg-white">
      {/* Header matching existing card layout */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#eef2ef] px-5 py-4 sm:px-6">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-[#111815]">
            {isCustomer ? 'Customer khata' : 'Supplier khata'}
          </h1>
          <p className="mt-0.5 text-xs text-[#64736c]">
            {isCustomer
              ? 'Customer udhaar, payments, CNIC, and itemized saman lists'
              : 'Wholesale maal purchases, payments, and supplier balances'}
          </p>
        </div>

        <button
          type="button"
          onClick={onAddParty}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#144d36] whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Add {isCustomer ? 'customer' : 'supplier'}</span>
        </button>
      </div>

      {/* Filters bar */}
      <div className="flex flex-col gap-3 border-b border-[#eef2ef] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#73837c]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                isCustomer ? 'Search name, phone, or CNIC...' : 'Search name, phone, or company...'
              }
              aria-label={`Search ${isCustomer ? 'customers' : 'suppliers'}`}
              className="w-full rounded-lg border border-[#d4ddd8] bg-white py-1.5 pr-3 pl-8 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none"
            />
          </div>

          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as FilterMode)}
            aria-label={`Filter ${isCustomer ? 'customers' : 'suppliers'}`}
            className="rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none"
          >
            <option value="all">Active accounts</option>
            <option value="pending">Pending balance</option>
            <option value="settled">Settled</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-[#5d6c65]">
          <span>
            {rows.length.toLocaleString('en-PK')} total ·{' '}
            <strong
              className={`font-mono tabular-nums ${
                isCustomer ? 'text-[#196144]' : 'text-[#b91c1c]'
              }`}
            >
              {formatPKR(totalBalance)}
            </strong>
          </span>
          <button
            type="button"
            onClick={() => setShowTxSearch((prev) => !prev)}
            className={`inline-flex cursor-pointer items-center gap-1 font-medium ${
              showTxSearch ? 'text-[#196144]' : 'text-[#3b4a44] hover:text-[#196144]'
            }`}
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Find transaction</span>
          </button>
          <button
            type="button"
            onClick={onOpenTrash}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-[#3b4a44] hover:text-[#b91c1c]"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{trashCount > 0 ? `Trash (${trashCount})` : 'Trash box'}</span>
          </button>
        </div>
      </div>

      {(!isCloudOnline && list.length > 0) ||
      (cloudTotalCount !== null && cloudTotalCount > list.length) ? (
        <div className="border-b border-[#eef2ef] bg-[#fafbfa] px-5 py-2 text-[11px] text-[#5d6c65] sm:px-6">
          {cloudTotalCount !== null && cloudTotalCount > list.length
            ? `Showing ${list.length.toLocaleString('en-PK')} of ${cloudTotalCount.toLocaleString('en-PK')} cloud ${isCustomer ? 'customers' : 'suppliers'} saved on this device. Some cloud records have not been downloaded yet.`
            : `Offline — showing ${list.length.toLocaleString('en-PK')} ${isCustomer ? 'customers' : 'suppliers'} saved on this device${pendingCount > 0 ? ` (${pendingCount} pending upload)` : ''}.`}
        </div>
      ) : null}

      {/* On-demand historical transaction search (keeps default view clean & minimal) */}
      {showTxSearch && (
        <TransactionSearchPanel
          uid={uid}
          isCloudOnline={isCloudOnline}
          customers={customers}
          suppliers={suppliers}
          entries={entries}
          onSelectParty={(pType, pId) => {
            if (onSelectTransactionParty) onSelectTransactionParty(pType, pId);
            else onSelectParty(pId);
          }}
          onMergeCloudRecords={onMergeCloudRecords}
          onClose={() => setShowTxSearch(false)}
        />
      )}

      {/* Empty or Populated Table */}
      {paged.items.length === 0 ? (
        <div className="px-6 py-16 text-center">
          <p className="text-sm font-semibold text-[#17211d]">
            No {isCustomer ? 'customers' : 'suppliers'} for this filter
          </p>
          <p className="mt-1 text-xs text-[#64736c]">
            Add a {isCustomer ? 'customer' : 'supplier'} above, or switch the filter to see inactive accounts.
          </p>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#eef2ef] text-xs font-medium text-[#64736c]">
                  <th className="px-6 py-2.5">Account</th>
                  <th className="hidden px-6 py-2.5 md:table-cell">
                    {isCustomer ? 'CNIC / Address' : 'Company'}
                  </th>
                  <th className="px-6 py-2.5 text-right">Balance</th>
                  <th className="w-10 px-3 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f1f4f2]">
                {paged.items.map(({ party, balance }) => {
                  const meta = isCustomer
                    ? [(party as Customer).cnic, (party as Customer).address]
                        .filter(Boolean)
                        .join(' · ')
                    : (party as Supplier).company;

                  return (
                    <tr
                      key={party.id}
                      onClick={() => onSelectParty(party.id)}
                      className="cursor-pointer transition-colors hover:bg-[#f7faf8]"
                    >
                      <td className="px-6 py-3.5">
                        <div className="font-semibold text-[#17211d]">
                          {party.name}
                          {party.isInactive && (
                            <span className="ml-2 text-xs font-normal text-[#64736c]">
                              · Inactive
                            </span>
                          )}
                        </div>
                        {party.phone && (
                          <div className="mt-0.5 font-mono text-xs text-[#64736c]">
                            {party.phone}
                          </div>
                        )}
                      </td>
                      <td className="hidden px-6 py-3.5 text-xs text-[#5d6c65] md:table-cell">
                        {meta || '—'}
                      </td>
                      <td className="px-6 py-3.5 text-right">
                        <div
                          className={`font-mono font-semibold tabular-nums ${
                            balance > 0
                              ? isCustomer
                                ? 'text-[#196144]'
                                : 'text-[#b91c1c]'
                              : 'text-[#5d6c65]'
                          }`}
                        >
                          {formatPKR(Math.abs(balance))}
                        </div>
                        <div className="text-[11px] text-[#64736c]">
                          {balance > 0
                            ? isCustomer
                              ? 'Lena'
                              : 'Dena'
                            : balance < 0
                              ? 'Advance'
                              : 'Settled'}
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-[#8a9992]">
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {paged.totalMatched > HISTORY_PAGE_SIZE_OPTIONS[0] && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eef2ef] px-5 py-3 text-xs text-[#5d6c65] sm:px-6">
              <div className="flex items-center gap-2.5">
                <span>
                  Showing {paged.rangeStart.toLocaleString('en-PK')}–
                  {paged.rangeEnd.toLocaleString('en-PK')} of{' '}
                  {paged.totalMatched.toLocaleString('en-PK')} (Page {paged.page + 1} of{' '}
                  {paged.totalPages})
                </span>
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  aria-label="Accounts per page"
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
                  disabled={!paged.hasPrev}
                  onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#d4ddd8] bg-white px-2.5 py-1 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={!paged.hasNext}
                  onClick={() => setPageIndex((p) => p + 1)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#d4ddd8] bg-white px-2.5 py-1 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
};
