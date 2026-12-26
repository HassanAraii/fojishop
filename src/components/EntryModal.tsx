import React, { useEffect, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Plus, Trash2, X } from 'lucide-react';
import type { EntryType, LedgerEntry, PartyType, SamanItem } from '../types/khata';
import {
  calculateItemsTotal,
  formatPKR,
  LIMITS,
  sanitizeItems,
  todayIsoDate,
} from '../utils/khata';

interface EntryModalProps {
  open: boolean;
  partyType: PartyType;
  partyId: string;
  partyName: string;
  defaultEntryType: EntryType;
  editing?: LedgerEntry | null;
  onClose: () => void;
  onSave: (data: {
    id?: string;
    partyType: PartyType;
    partyId: string;
    entryType: EntryType;
    amount: number;
    items: SamanItem[];
    note: string;
    entryDate: string;
    baseVersion?: number;
    baseUpdatedAt?: number;
  }) => void;
}

function isoToDmy(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function parseDmyToIso(text: string): string | null {
  const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatDmyInput(raw: string, prev: string): string {
  const cleaned = raw.replace(/[^\d/]/g, '').slice(0, 10);
  if (cleaned.length < prev.length) return cleaned;
  if (/^\d{1,2}\/$/.test(cleaned) || /^\d{1,2}\/\d{1,2}\/$/.test(cleaned)) {
    return cleaned;
  }
  if (/^\d{1,2}\/\d{1,2}$/.test(cleaned)) return cleaned;
  if (/^\d{1,2}\/\d{1,2}\/\d{0,4}$/.test(cleaned)) return cleaned;
  const digits = cleaned.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function parseIsoParts(iso: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match) {
    return {
      year: Number(match[1]),
      month: Number(match[2]) - 1,
      day: Number(match[3]),
    };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
}

function buildIso(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export const EntryModal: React.FC<EntryModalProps> = ({
  open,
  partyType,
  partyId,
  partyName,
  defaultEntryType,
  editing,
  onClose,
  onSave,
}) => {
  const [entryType, setEntryType] = useState<EntryType>(defaultEntryType);
  const [amount, setAmount] = useState('');
  const [entryDate, setEntryDate] = useState(todayIsoDate());
  const [dateText, setDateText] = useState(isoToDmy(todayIsoDate()));
  const [note, setNote] = useState('');
  const [useItems, setUseItems] = useState(false);
  const [items, setItems] = useState<Array<{ name: string; qty: string; rate: string }>>([]);
  const [error, setError] = useState('');
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [viewYear, setViewYear] = useState(() => parseIsoParts(todayIsoDate()).year);
  const [viewMonth, setViewMonth] = useState(() => parseIsoParts(todayIsoDate()).month);
  const dateFieldRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError('');
    setCalendarOpen(false);
    if (editing) {
      const parts = parseIsoParts(editing.entryDate);
      setViewYear(parts.year);
      setViewMonth(parts.month);
      setEntryType(editing.entryType);
      setAmount(String(editing.amount));
      setEntryDate(editing.entryDate);
      setDateText(isoToDmy(editing.entryDate));
      setNote(editing.note);
      if (editing.items && editing.items.length > 0) {
        setUseItems(true);
        setItems(
          editing.items.map((i) => ({
            name: i.name,
            qty: String(i.qty),
            rate: String(i.rate),
          }))
        );
      } else {
        setUseItems(false);
        setItems([]);
      }
    } else {
      const today = todayIsoDate();
      const parts = parseIsoParts(today);
      setViewYear(parts.year);
      setViewMonth(parts.month);
      setEntryType(defaultEntryType);
      setAmount('');
      setEntryDate(today);
      setDateText(isoToDmy(today));
      setNote('');
      setUseItems(false);
      setItems([{ name: '', qty: '1', rate: '' }]);
    }
  }, [open, editing, defaultEntryType]);

  useEffect(() => {
    if (!calendarOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dateFieldRef.current && !dateFieldRef.current.contains(e.target as Node)) {
        setCalendarOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCalendarOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [calendarOpen]);

  if (!open) return null;

  const isCreditEntry = entryType === 'udhaar' || entryType === 'purchase';
  const parsedItems: SamanItem[] = sanitizeItems(
    items.map((row) => ({
      name: row.name,
      qty: Number(row.qty),
      rate: Number(row.rate),
    }))
  );
  const itemsTotal = calculateItemsTotal(parsedItems);

  const handleAddItemRow = () => {
    if (items.length >= LIMITS.maxItems) return;
    setItems((prev) => [...prev, { name: '', qty: '1', rate: '' }]);
  };

  const handleRemoveItemRow = (index: number) => {
    setItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleUpdateItem = (index: number, field: 'name' | 'qty' | 'rate', val: string) => {
    setItems((prev) => prev.map((row, idx) => (idx === index ? { ...row, [field]: val } : row)));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const useSaman = isCreditEntry && useItems;
    const finalAmount = useSaman ? itemsTotal : Number(amount);

    if (useSaman && parsedItems.length === 0) {
      setError('Add at least one valid item with name, qty, and rate.');
      return;
    }
    if (!Number.isFinite(finalAmount) || finalAmount <= 0) {
      setError('Please enter a valid amount greater than 0.');
      return;
    }
    if (finalAmount > LIMITS.maxAmount) {
      setError('Amount exceeds the maximum allowed limit.');
      return;
    }

    const parsedDate = parseDmyToIso(dateText);
    if (!parsedDate) {
      setError('Please enter a valid date in DD/MM/YYYY format.');
      return;
    }

    onSave({
      id: editing?.id,
      partyType,
      partyId,
      entryType,
      amount: finalAmount,
      items: useSaman ? parsedItems : [],
      note,
      entryDate: parsedDate,
      baseVersion: editing ? editing.version ?? 1 : undefined,
      baseUpdatedAt: editing ? editing.clientUpdatedAt ?? 0 : undefined,
    });
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Record entry for ${partyName}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#e3e8e5] bg-white p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-[#111815]">
              {editing ? 'Edit entry' : 'New khata entry'}
            </h2>
            <p className="mt-0.5 text-xs text-[#5d6c65]">{partyName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="cursor-pointer rounded-md p-1.5 text-[#5d6c65] hover:bg-[#f2f5f3]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#f2f5f3] p-1">
            <button
              type="button"
              onClick={() => setEntryType(partyType === 'customer' ? 'udhaar' : 'purchase')}
              className={`cursor-pointer rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                isCreditEntry
                  ? 'bg-white text-[#b91c1c] shadow-sm'
                  : 'text-[#52605a] hover:text-[#17211d]'
              }`}
            >
              {partyType === 'customer' ? 'Udhaar given (Lena)' : 'Maal purchased (Dena)'}
            </button>
            <button
              type="button"
              onClick={() => setEntryType('payment')}
              className={`cursor-pointer rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                !isCreditEntry
                  ? 'bg-white text-[#196144] shadow-sm'
                  : 'text-[#52605a] hover:text-[#17211d]'
              }`}
            >
              {partyType === 'customer' ? 'Payment received' : 'Payment paid'}
            </button>
          </div>

          {isCreditEntry && (
            <div className="flex items-center justify-between gap-2 border-y border-[#eef2ef] py-2.5">
              <span className="text-xs font-medium text-[#3b4a44]">
                Add itemized saman list?
              </span>
              <button
                type="button"
                onClick={() => {
                  setUseItems((prev) => {
                    const next = !prev;
                    if (next && items.length === 0) {
                      setItems([{ name: '', qty: '1', rate: '' }]);
                    }
                    return next;
                  });
                }}
                className={`cursor-pointer rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  useItems
                    ? 'bg-[#196144] text-white'
                    : 'border border-[#d4ddd8] bg-white text-[#3b4a44] hover:bg-[#f2f5f3]'
                }`}
              >
                {useItems ? 'Using item list' : 'Switch to item list'}
              </button>
            </div>
          )}

          {isCreditEntry && useItems ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-12 gap-2 text-[11px] font-medium text-[#5d6c65]">
                <span className="col-span-6">Item name</span>
                <span className="col-span-2 text-right">Qty</span>
                <span className="col-span-3 text-right">Rate</span>
                <span className="col-span-1" />
              </div>
              {items.map((row, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-2">
                  <input
                    type="text"
                    maxLength={LIMITS.itemName}
                    value={row.name}
                    onChange={(e) => handleUpdateItem(idx, 'name', e.target.value)}
                    placeholder="e.g. Atta 10kg"
                    aria-label={`Item ${idx + 1} name`}
                    className="col-span-6 rounded-lg border border-[#d4ddd8] px-2.5 py-1.5 text-xs focus:border-[#196144] focus:outline-none"
                  />
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    value={row.qty}
                    onChange={(e) => handleUpdateItem(idx, 'qty', e.target.value)}
                    aria-label={`Item ${idx + 1} quantity`}
                    className="col-span-2 rounded-lg border border-[#d4ddd8] px-2 py-1.5 text-right font-mono text-xs tabular-nums focus:border-[#196144] focus:outline-none"
                  />
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={row.rate}
                    onChange={(e) => handleUpdateItem(idx, 'rate', e.target.value)}
                    placeholder="Rs"
                    aria-label={`Item ${idx + 1} rate`}
                    className="col-span-3 rounded-lg border border-[#d4ddd8] px-2 py-1.5 text-right font-mono text-xs tabular-nums focus:border-[#196144] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => handleRemoveItemRow(idx)}
                    aria-label={`Remove item ${idx + 1}`}
                    className="col-span-1 flex cursor-pointer items-center justify-center rounded-md p-1 text-[#708079] hover:bg-[#fdf2f2] hover:text-[#b91c1c]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={handleAddItemRow}
                  disabled={items.length >= LIMITS.maxItems}
                  className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[#196144] hover:underline disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Add item</span>
                </button>
                <div className="text-right">
                  <span className="text-xs text-[#5d6c65]">Auto total: </span>
                  <span className="font-mono text-sm font-semibold tabular-nums text-[#111815]">
                    {formatPKR(itemsTotal)}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div>
              <label htmlFor="entry-amount" className="block text-xs font-medium text-[#3b4a44]">
                Amount (PKR) *
              </label>
              <input
                id="entry-amount"
                type="number"
                min="1"
                step="any"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0"
                className="mt-1 w-full rounded-lg border border-[#d4ddd8] px-3 py-2 font-mono text-base font-semibold tabular-nums text-[#17211d] focus:border-[#196144] focus:outline-none"
                autoFocus
              />
            </div>
          )}

          <div ref={dateFieldRef}>
            <label htmlFor="entry-date" className="block text-xs font-medium text-[#3b4a44]">
              Date (DD/MM/YYYY)
            </label>
            <div className="relative mt-1">
              <input
                id="entry-date"
                type="text"
                inputMode="numeric"
                placeholder="DD/MM/YYYY"
                maxLength={10}
                value={dateText}
                onChange={(e) => {
                  const formatted = formatDmyInput(e.target.value, dateText);
                  setDateText(formatted);
                  const iso = parseDmyToIso(formatted);
                  if (iso) {
                    setEntryDate(iso);
                    const parts = parseIsoParts(iso);
                    setViewYear(parts.year);
                    setViewMonth(parts.month);
                  }
                }}
                onBlur={() => {
                  const iso = parseDmyToIso(dateText);
                  if (iso) {
                    setEntryDate(iso);
                    setDateText(isoToDmy(iso));
                  }
                }}
                className="w-full rounded-lg border border-[#d4ddd8] px-3 py-2 pr-10 font-mono text-sm text-[#17211d] focus:border-[#196144] focus:outline-none"
              />
              <button
                type="button"
                aria-label="Open calendar"
                aria-expanded={calendarOpen}
                onClick={() => {
                  if (!calendarOpen) {
                    const parts = parseIsoParts(entryDate);
                    setViewYear(parts.year);
                    setViewMonth(parts.month);
                  }
                  setCalendarOpen((prev) => !prev);
                }}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-1 text-[#5d6c65] hover:bg-[#f2f5f3] hover:text-[#17211d]"
              >
                <Calendar className="h-4 w-4" aria-hidden="true" />
              </button>

              {calendarOpen && (() => {
                const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
                const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
                const todayIso = todayIsoDate();
                const cells: Array<number | null> = [];
                for (let i = 0; i < firstWeekday; i++) cells.push(null);
                for (let d = 1; d <= daysInMonth; d++) cells.push(d);

                const goPrevMonth = () => {
                  if (viewMonth === 0) {
                    setViewMonth(11);
                    setViewYear((y) => Math.max(1900, y - 1));
                  } else {
                    setViewMonth((m) => m - 1);
                  }
                };
                const goNextMonth = () => {
                  if (viewMonth === 11) {
                    setViewMonth(0);
                    setViewYear((y) => Math.min(2100, y + 1));
                  } else {
                    setViewMonth((m) => m + 1);
                  }
                };
                const selectDay = (iso: string) => {
                  setEntryDate(iso);
                  setDateText(isoToDmy(iso));
                  const parts = parseIsoParts(iso);
                  setViewYear(parts.year);
                  setViewMonth(parts.month);
                  setError('');
                  setCalendarOpen(false);
                };

                return (
                  <div
                    role="dialog"
                    aria-label="Choose date"
                    className="absolute right-0 bottom-full z-30 mb-1.5 w-72 rounded-xl border border-[#d4ddd8] bg-white p-3 shadow-lg"
                  >
                    <div className="mb-2 flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={goPrevMonth}
                        aria-label="Previous month"
                        className="cursor-pointer rounded-md p-1 text-[#3b4a44] hover:bg-[#f2f5f3]"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <div className="flex items-center gap-1">
                        <select
                          aria-label="Select month"
                          value={viewMonth}
                          onChange={(e) => setViewMonth(Number(e.target.value))}
                          className="cursor-pointer rounded-md border border-[#e3e8e5] bg-white px-1.5 py-0.5 text-xs font-semibold text-[#111815] focus:border-[#196144] focus:outline-none"
                        >
                          {MONTH_NAMES.map((name, idx) => (
                            <option key={name} value={idx}>
                              {name}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label="Select year"
                          value={viewYear}
                          onChange={(e) => setViewYear(Number(e.target.value))}
                          className="cursor-pointer rounded-md border border-[#e3e8e5] bg-white px-1.5 py-0.5 font-mono text-xs font-semibold text-[#111815] focus:border-[#196144] focus:outline-none"
                        >
                          {Array.from({ length: 21 }, (_, i) => viewYear - 10 + i)
                            .filter((y) => y >= 1900 && y <= 2100)
                            .map((y) => (
                              <option key={y} value={y}>
                                {y}
                              </option>
                            ))}
                        </select>
                      </div>
                      <button
                        type="button"
                        onClick={goNextMonth}
                        aria-label="Next month"
                        className="cursor-pointer rounded-md p-1 text-[#3b4a44] hover:bg-[#f2f5f3]"
                      >
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="grid grid-cols-7 gap-0.5 text-center text-[11px] font-medium text-[#64736c]">
                      {WEEKDAYS.map((wd) => (
                        <div key={wd} className="py-1">
                          {wd}
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-7 gap-0.5 text-center">
                      {cells.map((day, idx) => {
                        if (day === null) {
                          return <div key={`empty-${idx}`} />;
                        }
                        const cellIso = buildIso(viewYear, viewMonth, day);
                        const isSelected = cellIso === entryDate;
                        const isToday = cellIso === todayIso;
                        return (
                          <button
                            key={cellIso}
                            type="button"
                            onClick={() => selectDay(cellIso)}
                            className={`cursor-pointer rounded-md py-1.5 font-mono text-xs tabular-nums transition-colors ${
                              isSelected
                                ? 'bg-[#196144] font-semibold text-white'
                                : isToday
                                  ? 'border border-[#196144] font-semibold text-[#196144] hover:bg-[#edf4f0]'
                                  : 'text-[#17211d] hover:bg-[#f2f5f3]'
                            }`}
                          >
                            {day}
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-2 flex items-center justify-between border-t border-[#eef2ef] pt-2">
                      <button
                        type="button"
                        onClick={() => selectDay(todayIso)}
                        className="cursor-pointer text-xs font-semibold text-[#196144] hover:underline"
                      >
                        Today ({isoToDmy(todayIso)})
                      </button>
                      <button
                        type="button"
                        onClick={() => setCalendarOpen(false)}
                        className="cursor-pointer text-xs text-[#5d6c65] hover:text-[#111815]"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>

          <div>
            <label htmlFor="entry-note" className="block text-xs font-medium text-[#3b4a44]">
              Note (optional)
            </label>
            <textarea
              id="entry-note"
              rows={2}
              maxLength={LIMITS.note}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Any reference or detail..."
              className="mt-1 w-full rounded-lg border border-[#d4ddd8] px-3 py-2 text-sm text-[#17211d] focus:border-[#196144] focus:outline-none"
            />
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-[#b91c1c]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-4 py-2 text-sm font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="cursor-pointer rounded-lg bg-[#196144] px-4 py-2 text-sm font-semibold text-white hover:bg-[#144d36]"
            >
              {editing ? 'Update entry' : 'Save entry'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
