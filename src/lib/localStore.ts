import type {
  Customer,
  Expense,
  KhataBackup,
  LedgerEntry,
  Supplier,
  TrashItem,
} from '../types/khata';
import { todayIsoDate } from '../utils/khata';

const LOCAL_STORAGE_KEY = 'rooh_e_rawah_offline_khata_v1';

export interface LocalKhataSnapshot {
  shopName: string;
  ownerPhone: string;
  customers: Customer[];
  suppliers: Supplier[];
  entries: LedgerEntry[];
  expenses: Expense[];
  trash?: TrashItem[];
  savedAt: string;
  hasUnsyncedLocalData: boolean;
}

export function createEmptySnapshot(): LocalKhataSnapshot {
  return {
    shopName: 'Rooh e Rawah',
    ownerPhone: '',
    customers: [],
    suppliers: [],
    entries: [],
    expenses: [],
    trash: [],
    savedAt: new Date().toISOString(),
    hasUnsyncedLocalData: false,
  };
}

export function loadLocalSnapshot(storageKey: string = LOCAL_STORAGE_KEY): LocalKhataSnapshot {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return createEmptySnapshot();
    const parsed = JSON.parse(raw) as Partial<LocalKhataSnapshot>;
    return {
      shopName: typeof parsed.shopName === 'string' && parsed.shopName.trim() ? parsed.shopName : 'Rooh e Rawah',
      ownerPhone: typeof parsed.ownerPhone === 'string' ? parsed.ownerPhone : '',
      customers: Array.isArray(parsed.customers) ? parsed.customers : [],
      suppliers: Array.isArray(parsed.suppliers) ? parsed.suppliers : [],
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      expenses: Array.isArray(parsed.expenses) ? parsed.expenses : [],
      trash: Array.isArray(parsed.trash) ? parsed.trash : [],
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
      hasUnsyncedLocalData: Boolean(parsed.hasUnsyncedLocalData),
    };
  } catch {
    return createEmptySnapshot();
  }
}

export function saveLocalSnapshot(
  snapshot: LocalKhataSnapshot,
  storageKey: string = LOCAL_STORAGE_KEY
): void {
  try {
    const payload: LocalKhataSnapshot = {
      ...snapshot,
      savedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(storageKey, JSON.stringify(payload));
  } catch (err) {
    console.warn('Could not save local offline mirror:', err);
  }
}

export function getUserMirrorKey(uid: string): string {
  return `rooh_e_rawah_mirror_${uid}`;
}

export function getOfflineGuestKey(): string {
  return LOCAL_STORAGE_KEY;
}

export function buildExportFileName(prefix: string): string {
  const safe = prefix.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'khata';
  return `${safe}-${todayIsoDate()}.json`;
}

export function downloadJsonFile(data: KhataBackup, fileName: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Generates a small demo dataset (10 docs total) only when explicitly clicked by the user.
 */
export function createDemoDataset(ownerId: string): {
  customers: Customer[];
  suppliers: Supplier[];
  entries: LedgerEntry[];
  expenses: Expense[];
} {
  const today = todayIsoDate();
  const customers: Customer[] = [
    {
      id: 'demo_cust_tariq',
      ownerId,
      name: 'Tariq Mahmood',
      phone: '0300-4521890',
      cnic: '35202-4812031-1',
      address: 'Gali 4, Model Town',
      notes: 'Monthly grocery account',
      isInactive: false,
    },
    {
      id: 'demo_cust_sana',
      ownerId,
      name: 'Sana Ullah',
      phone: '0321-7712304',
      cnic: '35201-9910421-3',
      address: 'Near Masjid Noor',
      notes: 'Usually pays on the 5th',
      isInactive: false,
    },
  ];
  const suppliers: Supplier[] = [
    {
      id: 'demo_supp_alnoor',
      ownerId,
      name: 'Al-Noor Wholesale',
      phone: '0301-8842100',
      company: 'Al-Noor Traders',
      notes: 'Weekly flour and sugar supply',
      isInactive: false,
    },
  ];
  const entries: LedgerEntry[] = [
    {
      id: 'demo_ent_1',
      ownerId,
      partyType: 'customer',
      partyId: 'demo_cust_tariq',
      entryType: 'udhaar',
      amount: 3450,
      items: [
        { name: 'Chakki Atta 20kg', qty: 1, rate: 2400 },
        { name: 'Sugar 5kg', qty: 5, rate: 150 },
        { name: 'Tea Pack', qty: 1, rate: 300 },
      ],
      note: 'Morning order',
      entryDate: today,
    },
    {
      id: 'demo_ent_2',
      ownerId,
      partyType: 'customer',
      partyId: 'demo_cust_tariq',
      entryType: 'payment',
      amount: 1000,
      items: [],
      note: 'Partial payment received',
      entryDate: today,
    },
    {
      id: 'demo_ent_3',
      ownerId,
      partyType: 'customer',
      partyId: 'demo_cust_sana',
      entryType: 'udhaar',
      amount: 1850,
      items: [{ name: 'Cooking Oil 3L', qty: 1, rate: 1850 }],
      note: 'Sent with nephew',
      entryDate: today,
    },
    {
      id: 'demo_ent_4',
      ownerId,
      partyType: 'supplier',
      partyId: 'demo_supp_alnoor',
      entryType: 'purchase',
      amount: 14000,
      items: [{ name: 'Atta Bags 20kg', qty: 6, rate: 2000 }, { name: 'Dal Chana 10kg', qty: 1, rate: 2000 }],
      note: 'Weekly stock invoice #114',
      entryDate: today,
    },
    {
      id: 'demo_ent_5',
      ownerId,
      partyType: 'supplier',
      partyId: 'demo_supp_alnoor',
      entryType: 'payment',
      amount: 6000,
      items: [],
      note: 'Advance paid',
      entryDate: today,
    },
  ];
  return { customers, suppliers, entries, expenses: [] };
}
