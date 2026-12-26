import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Customer, PartyType, Supplier } from '../types/khata';
import { LIMITS } from '../utils/khata';

interface PartyModalProps {
  open: boolean;
  partyType: PartyType;
  editing?: Customer | Supplier | null;
  onClose: () => void;
  onSaveCustomer: (data: {
    id?: string;
    name: string;
    phone: string;
    cnic: string;
    address: string;
    notes: string;
    isInactive?: boolean;
    baseVersion?: number;
    baseUpdatedAt?: number;
  }) => void;
  onSaveSupplier: (data: {
    id?: string;
    name: string;
    phone: string;
    company: string;
    notes: string;
    isInactive?: boolean;
    baseVersion?: number;
    baseUpdatedAt?: number;
  }) => void;
}

export const PartyModal: React.FC<PartyModalProps> = ({
  open,
  partyType,
  editing,
  onClose,
  onSaveCustomer,
  onSaveSupplier,
}) => {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [cnicOrCompany, setCnicOrCompany] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    if (editing) {
      setName(editing.name);
      setPhone(editing.phone);
      if (partyType === 'customer') {
        const c = editing as Customer;
        setCnicOrCompany(c.cnic);
        setAddress(c.address);
      } else {
        const s = editing as Supplier;
        setCnicOrCompany(s.company);
        setAddress('');
      }
      setNotes(editing.notes);
    } else {
      setName('');
      setPhone('');
      setCnicOrCompany('');
      setAddress('');
      setNotes('');
    }
  }, [open, editing, partyType]);

  if (!open) return null;

  const isCustomer = partyType === 'customer';
  const heading = editing
    ? `Edit ${isCustomer ? 'customer' : 'supplier'}`
    : `Add new ${isCustomer ? 'customer' : 'supplier'}`;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError(`Please enter the ${isCustomer ? 'customer' : 'supplier'} name.`);
      return;
    }
    if (isCustomer) {
      onSaveCustomer({
        id: editing?.id,
        name: cleanName,
        phone,
        cnic: cnicOrCompany,
        address,
        notes,
        isInactive: editing?.isInactive ?? false,
        baseVersion: editing ? editing.version ?? 1 : undefined,
        baseUpdatedAt: editing ? editing.clientUpdatedAt ?? 0 : undefined,
      });
    } else {
      onSaveSupplier({
        id: editing?.id,
        name: cleanName,
        phone,
        company: cnicOrCompany,
        notes,
        isInactive: editing?.isInactive ?? false,
        baseVersion: editing ? editing.version ?? 1 : undefined,
        baseUpdatedAt: editing ? editing.clientUpdatedAt ?? 0 : undefined,
      });
    }
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-md rounded-xl border border-[#e3e8e5] bg-white p-6">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold text-[#111815]">{heading}</h2>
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
          <div>
            <label htmlFor="party-name" className="block text-xs font-medium text-[#3b4a44]">
              Full name *
            </label>
            <input
              id="party-name"
              type="text"
              maxLength={LIMITS.name}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isCustomer ? 'e.g. Muhammad Tariq' : 'e.g. Al-Noor Traders'}
              className="mt-1 w-full rounded-lg border border-[#d4ddd8] px-3 py-2 text-sm text-[#17211d] focus:border-[#196144] focus:outline-none"
              autoFocus
            />
          </div>

          <div>
            <label htmlFor="party-phone" className="block text-xs font-medium text-[#3b4a44]">
              Phone number (for WhatsApp reminders)
            </label>
            <input
              id="party-phone"
              type="tel"
              maxLength={LIMITS.phone}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="0300-1234567"
              className="mt-1 w-full rounded-lg border border-[#d4ddd8] px-3 py-2 font-mono text-sm text-[#17211d] focus:border-[#196144] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="party-meta" className="block text-xs font-medium text-[#3b4a44]">
              {isCustomer ? 'CNIC (optional)' : 'Company / supply category (optional)'}
            </label>
            <input
              id="party-meta"
              type="text"
              maxLength={isCustomer ? LIMITS.cnic : LIMITS.company}
              value={cnicOrCompany}
              onChange={(e) => setCnicOrCompany(e.target.value)}
              placeholder={isCustomer ? '35202-1234567-1' : 'e.g. Flour & Sugar Wholesale'}
              className={`mt-1 w-full rounded-lg border border-[#d4ddd8] px-3 py-2 text-sm text-[#17211d] focus:border-[#196144] focus:outline-none ${
                isCustomer ? 'font-mono' : ''
              }`}
            />
          </div>

          {isCustomer && (
            <div>
              <label htmlFor="party-address" className="block text-xs font-medium text-[#3b4a44]">
                Address / mohalla (optional)
              </label>
              <input
                id="party-address"
                type="text"
                maxLength={LIMITS.address}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="e.g. Gali 4, Model Town"
                className="mt-1 w-full rounded-lg border border-[#d4ddd8] px-3 py-2 text-sm text-[#17211d] focus:border-[#196144] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="party-notes" className="block text-xs font-medium text-[#3b4a44]">
              Notes (optional)
            </label>
            <textarea
              id="party-notes"
              rows={2}
              maxLength={LIMITS.note}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Payment schedule, reference, etc."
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
              {editing ? 'Save changes' : `Save ${isCustomer ? 'customer' : 'supplier'}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
