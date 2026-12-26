import React, { useMemo, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, RotateCcw, Search, Trash2 } from 'lucide-react';
import type { Customer, Expense, LedgerEntry, Supplier, TrashItem, TrashItemType } from '../types/khata';
import { formatDisplayDate, formatPKR } from '../utils/khata';

interface TrashBoxViewProps {
  items: TrashItem[];
  onBack: () => void;
  backLabel?: string;
  onRestore: (trashId: string) => void;
  onDeletePermanent: (trashId: string) => void;
  onEmptyTrash: () => void;
}

const TYPE_LABEL: Record<TrashItemType, string> = {
  customer: 'Customer',
  supplier: 'Supplier',
  entry: 'Entry',
  expense: 'Expense',
};

function parsePreview(item: TrashItem): {
  party?: Customer | Supplier;
  entries?: LedgerEntry[];
  entry?: LedgerEntry;
  expense?: Expense;
} | null {
  try {
    return JSON.parse(item.payloadJson) as {
      party?: Customer | Supplier;
      entries?: LedgerEntry[];
      entry?: LedgerEntry;
      expense?: Expense;
    };
  } catch {
    return null;
  }
}

export const TrashBoxView: React.FC<TrashBoxViewProps> = ({
  items,
  onBack,
  backLabel = 'Back to customers',
  onRestore,
  onDeletePermanent,
  onEmptyTrash,
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | TrashItemType>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== 'all' && item.itemType !== typeFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        TYPE_LABEL[item.itemType].toLowerCase().includes(q)
      );
    });
  }, [items, search, typeFilter]);

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="no-print inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-[#3b4a44] hover:text-[#111815]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        <span>{backLabel}</span>
      </button>

      <section className="rounded-xl border border-[#e3e8e5] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#eef2ef] px-5 py-4 sm:px-6">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-[#111815]">Trash box</h1>
          <p className="mt-0.5 text-xs text-[#64736c]">
            Deleted accounts, balances, and entries stay here until you restore them or delete them permanently.
          </p>
        </div>

        {items.length > 0 && (
          confirmEmpty ? (
            <div className="inline-flex items-center gap-2 rounded-lg border border-[#edd2cf] bg-[#fdf2f2] px-3 py-1.5">
              <span className="text-xs font-medium text-[#9f2719]">Delete all permanently?</span>
              <button
                type="button"
                onClick={() => {
                  onEmptyTrash();
                  setConfirmEmpty(false);
                }}
                className="cursor-pointer rounded bg-[#b91c1c] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#991b1b]"
              >
                Yes
              </button>
              <button
                type="button"
                onClick={() => setConfirmEmpty(false)}
                className="cursor-pointer rounded bg-white px-2.5 py-1 text-xs text-[#3b4a44]"
              >
                No
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmEmpty(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#edd2cf] bg-white px-3.5 py-2 text-xs font-semibold text-[#b91c1c] transition-colors hover:bg-[#fdf2f2] whitespace-nowrap shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Empty trash</span>
            </button>
          )
        )}
      </div>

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
              placeholder="Search deleted items..."
              aria-label="Search trash box"
              className="w-full rounded-lg border border-[#d4ddd8] bg-white py-1.5 pr-3 pl-8 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | TrashItemType)}
            aria-label="Filter trash by type"
            className="rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs text-[#17211d] focus:border-[#196144] focus:outline-none"
          >
            <option value="all">All deleted</option>
            <option value="customer">Customers</option>
            <option value="supplier">Suppliers</option>
            <option value="entry">Entries</option>
          </select>
        </div>

        <div className="text-xs text-[#5d6c65]">
          <strong className="font-mono tabular-nums text-[#17211d]">{filtered.length}</strong>{' '}
          {filtered.length === 1 ? 'item' : 'items'} in Trash box
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="px-6 py-16 text-center">
          <p className="text-sm font-semibold text-[#17211d]">Trash box is empty</p>
          <p className="mt-1 text-xs text-[#64736c]">
            Anything you delete from customers, suppliers, or entries will be safely saved here.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[#f1f4f2]">
          {filtered.map((item) => {
            const isExpanded = expandedId === item.id;
            const isParty = item.itemType === 'customer' || item.itemType === 'supplier';
            const preview = isExpanded ? parsePreview(item) : null;
            const balanceLabel =
              item.itemType === 'customer'
                ? item.amount > 0
                  ? 'Lena balance'
                  : item.amount < 0
                    ? 'Advance'
                    : 'Settled'
                : item.itemType === 'supplier'
                  ? item.amount > 0
                    ? 'Dena balance'
                    : item.amount < 0
                      ? 'Advance'
                      : 'Settled'
                  : 'Amount';

            return (
              <div key={item.id} className="px-5 py-4 sm:px-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#17211d]">{item.title}</span>
                      <span className="rounded border border-[#e3e8e5] bg-[#f7f9f8] px-1.5 py-0.5 text-[11px] font-medium text-[#4f5e58]">
                        {TYPE_LABEL[item.itemType]}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#5d6c65]">
                      Deleted {formatDisplayDate(item.deletedDate)}
                      {item.subtitle ? ` · ${item.subtitle}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="text-right">
                      <div
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          item.itemType === 'customer' && item.amount > 0
                            ? 'text-[#196144]'
                            : item.amount > 0
                              ? 'text-[#b91c1c]'
                              : 'text-[#5d6c65]'
                        }`}
                      >
                        {formatPKR(Math.abs(item.amount))}
                      </div>
                      <div className="text-[11px] text-[#64736c]">{balanceLabel}</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {isParty && item.entryCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : item.id)}
                          aria-label={`${isExpanded ? 'Hide' : 'View'} saved details for ${item.title}`}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#d4ddd8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
                        >
                          <span>Details</span>
                          {isExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onRestore(item.id)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#196144] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#144d36]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Restore</span>
                      </button>

                      {confirmDeleteId === item.id ? (
                        <div className="inline-flex items-center gap-1 rounded-lg border border-[#edd2cf] bg-[#fdf2f2] px-2 py-1">
                          <span className="text-[11px] font-medium text-[#9f2719]">Forever?</span>
                          <button
                            type="button"
                            onClick={() => {
                              onDeletePermanent(item.id);
                              setConfirmDeleteId(null);
                            }}
                            className="cursor-pointer rounded bg-[#b91c1c] px-1.5 py-0.5 text-[11px] font-semibold text-white"
                          >
                            Yes
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="cursor-pointer rounded bg-white px-1.5 py-0.5 text-[11px] text-[#3b4a44]"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          aria-label={`Delete ${item.title} permanently`}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#edd2cf] bg-white px-2.5 py-1.5 text-xs font-medium text-[#b91c1c] hover:bg-[#fdf2f2]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Delete permanently</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {isExpanded && preview?.entries && preview.entries.length > 0 && (
                  <div className="mt-3 rounded-lg border border-[#eef2ef] bg-[#f9fbfa] p-3">
                    <p className="mb-2 text-[11px] font-semibold text-[#4f5e58]">
                      Preserved transaction history ({preview.entries.length}{' '}
                      {preview.entries.length === 1 ? 'entry' : 'entries'})
                    </p>
                    <div className="divide-y divide-[#eef2ef]">
                      {preview.entries.slice(0, 20).map((en) => (
                        <div
                          key={en.id}
                          className="flex items-center justify-between gap-3 py-1.5 text-xs"
                        >
                          <span className="truncate text-[#3b4a44]">
                            <span className="font-mono text-[#64736c]">
                              {formatDisplayDate(en.entryDate)}
                            </span>{' '}
                            ·{' '}
                            {en.entryType === 'payment'
                              ? 'Payment'
                              : en.entryType === 'purchase'
                                ? 'Maal bill'
                                : 'Udhaar'}
                            {en.note ? ` · ${en.note}` : ''}
                          </span>
                          <span className="font-mono font-semibold tabular-nums text-[#17211d]">
                            {formatPKR(en.amount)}
                          </span>
                        </div>
                      ))}
                      {preview.entries.length > 20 && (
                        <p className="pt-1.5 text-[11px] text-[#64736c]">
                          + {preview.entries.length - 20} more saved entries will also be restored.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      </section>
    </div>
  );
};
