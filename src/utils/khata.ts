import {
  type Customer,
  type Expense,
  type ExpenseCategory,
  EXPENSE_CATEGORIES,
  type KhataBackup,
  type LedgerEntry,
  type SamanItem,
  type Supplier,
  type TrashItem,
} from '../types/khata';

export const ID_REGEX = /^[a-zA-Z0-9_-]+$/;
export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const LIMITS = {
  shopName: 100,
  name: 100,
  phone: 32,
  cnic: 20,
  address: 200,
  company: 120,
  note: 400,
  title: 120,
  itemName: 80,
  maxItems: 25,
  maxAmount: 100000000,
  maxQty: 100000,
  maxRate: 10000000,
} as const;

export function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function currentMonthPrefix(): string {
  return todayIsoDate().slice(0, 7);
}

export function generateSafeId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'id';
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${cleanPrefix}_${ts}_${rand}`;
}

export function formatPKR(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const rounded = Math.round(safe);
  const abs = Math.abs(rounded).toLocaleString('en-PK');
  return rounded < 0 ? `-Rs ${abs}` : `Rs ${abs}`;
}

export function formatDisplayDate(iso: string): string {
  if (!DATE_REGEX.test(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-PK', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function toPaise(amount: number): number {
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
}

function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

export function roundCurrency2(amount: number): number {
  return fromPaise(toPaise(amount));
}

export function chunkArray<T>(items: T[], size: number = 400): T[][] {
  if (size <= 0) return [items];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function mergeUniqueById<T extends { id: string }>(...lists: T[][]): T[] {
  const map = new Map<string, T>();
  for (const list of lists) {
    for (const item of list) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

export function dedupeEntries(entries: LedgerEntry[]): LedgerEntry[] {
  const seen = new Set<string>();
  const unique: LedgerEntry[] = [];
  for (const entry of entries) {
    if (!entry.id || seen.has(entry.id)) continue;
    seen.add(entry.id);
    unique.push(entry);
  }
  return unique;
}

export function hasConcurrentConflict(params: {
  baseVersion: number;
  serverVersion: number;
  baseUpdatedAt: number;
  serverUpdatedAt: number;
}): boolean {
  if (params.serverVersion > params.baseVersion) return true;
  if (params.baseUpdatedAt > 0 && params.serverUpdatedAt > params.baseUpdatedAt) return true;
  return false;
}

export function calculateItemsTotal(items: SamanItem[]): number {
  let totalPaise = 0;
  for (const item of items) {
    const qty = Number(item.qty);
    const rate = Number(item.rate);
    if (!Number.isFinite(qty) || !Number.isFinite(rate) || qty <= 0 || rate < 0) {
      continue;
    }
    totalPaise += toPaise(qty * rate);
  }
  return fromPaise(totalPaise);
}

/**
 * Customer outstanding balance = Opening balance + Credit (udhaar) - Payments.
 * Supplier outstanding balance = Opening balance + Purchases - Payments.
 * Uses integer paise arithmetic and ID deduplication to guarantee exact totals.
 */
export function calculatePartyBalance(
  entries: LedgerEntry[],
  partyType: 'customer' | 'supplier',
  partyId: string,
  openingBalance: number = 0
): number {
  let balancePaise = toPaise(openingBalance);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.partyType !== partyType || entry.partyId !== partyId) continue;
    if (entry.id && seen.has(entry.id)) continue;
    if (entry.id) seen.add(entry.id);
    const amtPaise = toPaise(Number(entry.amount) || 0);
    if (partyType === 'customer') {
      balancePaise += entry.entryType === 'udhaar' ? amtPaise : -amtPaise;
    } else {
      balancePaise += entry.entryType === 'purchase' ? amtPaise : -amtPaise;
    }
  }
  return fromPaise(balancePaise);
}

export function calculateSummaryTotals(
  customers: Customer[],
  suppliers: Supplier[],
  entries: LedgerEntry[],
  expenses: Expense[] = [],
  monthPrefix: string = currentMonthPrefix()
) {
  const uniqueEntries = dedupeEntries(entries);
  const custBalancePaise = new Map<string, number>();
  const suppBalancePaise = new Map<string, number>();

  for (const c of customers) {
    custBalancePaise.set(c.id, toPaise(c.openingBalance ?? 0));
  }
  for (const s of suppliers) {
    suppBalancePaise.set(s.id, toPaise(s.openingBalance ?? 0));
  }

  for (const entry of uniqueEntries) {
    const amtPaise = toPaise(Number(entry.amount) || 0);
    if (entry.partyType === 'customer') {
      if (!custBalancePaise.has(entry.partyId)) continue;
      const cur = custBalancePaise.get(entry.partyId) ?? 0;
      custBalancePaise.set(entry.partyId, cur + (entry.entryType === 'udhaar' ? amtPaise : -amtPaise));
    } else {
      if (!suppBalancePaise.has(entry.partyId)) continue;
      const cur = suppBalancePaise.get(entry.partyId) ?? 0;
      suppBalancePaise.set(entry.partyId, cur + (entry.entryType === 'purchase' ? amtPaise : -amtPaise));
    }
  }

  let totalReceivablePaise = 0;
  let pendingCustomers = 0;
  for (const balPaise of custBalancePaise.values()) {
    if (balPaise > 0) {
      totalReceivablePaise += balPaise;
      pendingCustomers += 1;
    }
  }

  let totalPayablePaise = 0;
  let pendingSuppliers = 0;
  for (const balPaise of suppBalancePaise.values()) {
    if (balPaise > 0) {
      totalPayablePaise += balPaise;
      pendingSuppliers += 1;
    }
  }

  const seenExp = new Set<string>();
  let totalExpensesPaise = 0;
  let monthlyExpensesPaise = 0;
  for (const ex of expenses) {
    if (ex.id && seenExp.has(ex.id)) continue;
    if (ex.id) seenExp.add(ex.id);
    const amtPaise = toPaise(Number(ex.amount) || 0);
    totalExpensesPaise += amtPaise;
    if (ex.expenseDate.startsWith(monthPrefix)) {
      monthlyExpensesPaise += amtPaise;
    }
  }

  return {
    totalReceivable: Math.round(fromPaise(totalReceivablePaise)),
    pendingCustomers,
    totalPayable: Math.round(fromPaise(totalPayablePaise)),
    pendingSuppliers,
    totalExpenses: Math.round(fromPaise(totalExpensesPaise)),
    monthlyExpenses: Math.round(fromPaise(monthlyExpensesPaise)),
    netPosition: Math.round(fromPaise(totalReceivablePaise - totalPayablePaise)),
  };
}

export function calculateTodayStats(
  entries: LedgerEntry[],
  expenses: Expense[] = [],
  dateIso: string = todayIsoDate()
) {
  let todayReceivedPaise = 0;
  let todaySupplierPaidPaise = 0;
  for (const entry of dedupeEntries(entries)) {
    if (entry.entryDate !== dateIso) continue;
    const amtPaise = toPaise(Number(entry.amount) || 0);
    if (entry.partyType === 'customer' && entry.entryType === 'payment') {
      todayReceivedPaise += amtPaise;
    } else if (entry.partyType === 'supplier' && entry.entryType === 'payment') {
      todaySupplierPaidPaise += amtPaise;
    }
  }

  const seenExp = new Set<string>();
  let todayExpensesPaise = 0;
  for (const ex of expenses) {
    if (ex.expenseDate !== dateIso) continue;
    if (ex.id && seenExp.has(ex.id)) continue;
    if (ex.id) seenExp.add(ex.id);
    todayExpensesPaise += toPaise(Number(ex.amount) || 0);
  }

  return {
    todayReceived: Math.round(fromPaise(todayReceivedPaise)),
    todayPaidAndExpense: Math.round(fromPaise(todaySupplierPaidPaise + todayExpensesPaise)),
    todaySupplierPaid: Math.round(fromPaise(todaySupplierPaidPaise)),
    todayExpenses: Math.round(fromPaise(todayExpensesPaise)),
  };
}

/**
 * Normalizes Pakistani phone numbers into digits for WhatsApp wa.me links.
 * Examples:
 *  "0300-1234567" -> "923001234567"
 *  "+92 321 9876543" -> "923219876543"
 *  "3001234567" -> "923001234567"
 */
export function normalizePakistanPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('92') && digits.length >= 12 && digits.length <= 13) {
    return digits;
  }
  if (digits.startsWith('0092') && digits.length >= 14) {
    return digits.slice(2);
  }
  if (digits.startsWith('0') && digits.length === 11) {
    return `92${digits.slice(1)}`;
  }
  if (digits.startsWith('3') && digits.length === 10) {
    return `92${digits}`;
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return digits;
  }
  return null;
}

export function buildWhatsAppReminderUrl(params: {
  phone: string;
  partyName: string;
  balance: number;
  shopName: string;
  partyType: 'customer' | 'supplier';
}): string | null {
  const normalized = normalizePakistanPhone(params.phone);
  if (!normalized) return null;

  const formattedAmt = formatPKR(Math.abs(params.balance));
  const message =
    params.partyType === 'customer'
      ? `Assalam-o-Alaikum ${params.partyName},\n\n${params.shopName} se yaad dehani: aap ka baqaya khata ${formattedAmt} hai. Jab sahulat ho payment jama karwa dein. Shukriya!`
      : `Assalam-o-Alaikum ${params.partyName},\n\n${params.shopName} ke khata ke mutabiq hamari taraf se baqaya raqam ${formattedAmt} hai. Shukriya.`;

  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

export function sanitizeItems(items: SamanItem[]): SamanItem[] {
  return items
    .map((item) => ({
      name: String(item.name || '').trim().slice(0, LIMITS.itemName),
      qty: Number(item.qty),
      rate: Number(item.rate),
    }))
    .filter(
      (item) =>
        item.name.length > 0 &&
        Number.isFinite(item.qty) &&
        item.qty > 0 &&
        item.qty <= LIMITS.maxQty &&
        Number.isFinite(item.rate) &&
        item.rate >= 0 &&
        item.rate <= LIMITS.maxRate
    )
    .slice(0, LIMITS.maxItems);
}

export function buildSinglePartyBackup(params: {
  shopName: string;
  partyType: 'customer' | 'supplier';
  party: Customer | Supplier;
  entries: LedgerEntry[];
}): KhataBackup {
  const partyEntries = params.entries.filter(
    (e) => e.partyType === params.partyType && e.partyId === params.party.id
  );
  return {
    version: 1,
    app: 'rooh-e-rawah-khata',
    exportedAt: new Date().toISOString(),
    shopName: params.shopName,
    customers: params.partyType === 'customer' ? [params.party as Customer] : [],
    suppliers: params.partyType === 'supplier' ? [params.party as Supplier] : [],
    entries: partyEntries,
    expenses: [],
  };
}

function asCleanString(val: unknown, maxLen: number): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function asCleanId(val: unknown, prefix: string): string {
  if (typeof val === 'string' && ID_REGEX.test(val) && val.length <= 128) {
    return val;
  }
  return generateSafeId(prefix);
}

function asCleanDate(val: unknown): string {
  if (typeof val === 'string' && DATE_REGEX.test(val.slice(0, 10))) {
    return val.slice(0, 10);
  }
  return todayIsoDate();
}

function asCleanCategory(val: unknown): ExpenseCategory {
  if (typeof val === 'string' && (EXPENSE_CATEGORIES as string[]).includes(val)) {
    return val as ExpenseCategory;
  }
  return 'Other';
}

export interface DetailedBackupParseResult {
  backup: KhataBackup;
  skippedRecords: string[];
}

function asCleanOpeningBalance(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const num = Number(val);
  if (!Number.isFinite(num) || num < -LIMITS.maxAmount || num > LIMITS.maxAmount) {
    return undefined;
  }
  return roundCurrency2(num);
}

/**
 * Parses and validates imported JSON backup files safely while reporting every
 * skipped or invalid record instead of dropping anything silently.
 */
export function parseBackupJsonDetailed(
  rawText: string,
  ownerId: string,
  existingCustomerIds: Set<string> = new Set(),
  existingSupplierIds: Set<string> = new Set()
): DetailedBackupParseResult {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    throw new Error('Invalid JSON file. Please select a valid Rooh e Rawah backup file.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Backup file must be a JSON object.');
  }

  const skippedRecords: string[] = [];
  const rawCustomers = Array.isArray(parsed.customers) ? parsed.customers : [];
  const rawSuppliers = Array.isArray(parsed.suppliers) ? parsed.suppliers : [];
  const rawEntries = Array.isArray(parsed.entries)
    ? parsed.entries
    : Array.isArray(parsed.transactions)
      ? parsed.transactions
      : [];
  const rawExpenses = Array.isArray(parsed.expenses) ? parsed.expenses : [];
  const rawTrash = Array.isArray(parsed.trash) ? parsed.trash : [];

  const customerIdMap = new Map<string, string>();
  const seenCustIds = new Set<string>();
  const customers: Customer[] = [];
  for (let i = 0; i < rawCustomers.length; i++) {
    const item = rawCustomers[i];
    if (!item || typeof item !== 'object') {
      skippedRecords.push(`Customer #${i + 1}: invalid record object`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const name = asCleanString(rec.name, LIMITS.name);
    if (!name) {
      skippedRecords.push(`Customer #${i + 1}: missing name`);
      continue;
    }
    const originalId = typeof rec.id === 'string' ? rec.id : '';
    const id = asCleanId(rec.id, 'cust');
    if (seenCustIds.has(id)) {
      skippedRecords.push(`Customer "${name}": duplicate ID "${id}" skipped`);
      continue;
    }
    seenCustIds.add(id);
    if (originalId) customerIdMap.set(originalId, id);
    const openingBalance = asCleanOpeningBalance(rec.openingBalance);
    customers.push({
      id,
      ownerId,
      name,
      phone: asCleanString(rec.phone, LIMITS.phone),
      cnic: asCleanString(rec.cnic, LIMITS.cnic),
      address: asCleanString(rec.address, LIMITS.address),
      notes: asCleanString(rec.notes ?? rec.note, LIMITS.note),
      isInactive: Boolean(rec.isInactive ?? rec.inactive ?? false),
      ...(openingBalance !== undefined ? { openingBalance } : {}),
      ...(typeof rec.version === 'number' && Number.isInteger(rec.version) && rec.version >= 1
        ? { version: rec.version }
        : {}),
      ...(typeof rec.clientUpdatedAt === 'number' && Number.isFinite(rec.clientUpdatedAt) && rec.clientUpdatedAt >= 0
        ? { clientUpdatedAt: rec.clientUpdatedAt }
        : {}),
    });
  }

  const supplierIdMap = new Map<string, string>();
  const seenSuppIds = new Set<string>();
  const suppliers: Supplier[] = [];
  for (let i = 0; i < rawSuppliers.length; i++) {
    const item = rawSuppliers[i];
    if (!item || typeof item !== 'object') {
      skippedRecords.push(`Supplier #${i + 1}: invalid record object`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const name = asCleanString(rec.name, LIMITS.name);
    if (!name) {
      skippedRecords.push(`Supplier #${i + 1}: missing name`);
      continue;
    }
    const originalId = typeof rec.id === 'string' ? rec.id : '';
    const id = asCleanId(rec.id, 'supp');
    if (seenSuppIds.has(id)) {
      skippedRecords.push(`Supplier "${name}": duplicate ID "${id}" skipped`);
      continue;
    }
    seenSuppIds.add(id);
    if (originalId) supplierIdMap.set(originalId, id);
    const openingBalance = asCleanOpeningBalance(rec.openingBalance);
    suppliers.push({
      id,
      ownerId,
      name,
      phone: asCleanString(rec.phone, LIMITS.phone),
      company: asCleanString(rec.company, LIMITS.company),
      notes: asCleanString(rec.notes ?? rec.note, LIMITS.note),
      isInactive: Boolean(rec.isInactive ?? rec.inactive ?? false),
      ...(openingBalance !== undefined ? { openingBalance } : {}),
      ...(typeof rec.version === 'number' && Number.isInteger(rec.version) && rec.version >= 1
        ? { version: rec.version }
        : {}),
      ...(typeof rec.clientUpdatedAt === 'number' && Number.isFinite(rec.clientUpdatedAt) && rec.clientUpdatedAt >= 0
        ? { clientUpdatedAt: rec.clientUpdatedAt }
        : {}),
    });
  }

  const validCustomerIds = new Set([...customers.map((c) => c.id), ...existingCustomerIds]);
  const validSupplierIds = new Set([...suppliers.map((s) => s.id), ...existingSupplierIds]);
  const seenEntryIds = new Set<string>();
  const entries: LedgerEntry[] = [];

  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    if (!item || typeof item !== 'object') {
      skippedRecords.push(`Entry #${i + 1}: invalid record object`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const partyType = rec.partyType === 'supplier' ? 'supplier' : 'customer';
    const rawPartyId = typeof rec.partyId === 'string' ? rec.partyId : '';
    const mappedId =
      partyType === 'customer'
        ? customerIdMap.get(rawPartyId) ?? rawPartyId
        : supplierIdMap.get(rawPartyId) ?? rawPartyId;
    if (partyType === 'customer' && !validCustomerIds.has(mappedId)) {
      skippedRecords.push(`Entry #${i + 1}: missing customer "${rawPartyId || 'unknown'}"`);
      continue;
    }
    if (partyType === 'supplier' && !validSupplierIds.has(mappedId)) {
      skippedRecords.push(`Entry #${i + 1}: missing supplier "${rawPartyId || 'unknown'}"`);
      continue;
    }

    const amount = Number(rec.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > LIMITS.maxAmount) {
      skippedRecords.push(`Entry #${i + 1}: invalid amount "${String(rec.amount)}"`);
      continue;
    }

    const id = asCleanId(rec.id, 'ent');
    if (seenEntryIds.has(id)) {
      skippedRecords.push(`Entry #${i + 1}: duplicate ID "${id}" skipped`);
      continue;
    }
    seenEntryIds.add(id);

    const rawType = String(rec.entryType ?? rec.type ?? '').toLowerCase();
    const entryType =
      partyType === 'customer'
        ? rawType === 'payment' || rawType === 'received' || rawType === 'wasooli'
          ? 'payment'
          : 'udhaar'
        : rawType === 'payment' || rawType === 'paid'
          ? 'payment'
          : 'purchase';

    const items = Array.isArray(rec.items) ? sanitizeItems(rec.items as SamanItem[]) : [];
    entries.push({
      id,
      ownerId,
      partyType,
      partyId: mappedId,
      entryType,
      amount: roundCurrency2(amount),
      items,
      note: asCleanString(rec.note ?? rec.description, LIMITS.note),
      entryDate: asCleanDate(rec.entryDate ?? rec.date),
      ...(typeof rec.version === 'number' && Number.isInteger(rec.version) && rec.version >= 1
        ? { version: rec.version }
        : {}),
      ...(typeof rec.clientUpdatedAt === 'number' && Number.isFinite(rec.clientUpdatedAt) && rec.clientUpdatedAt >= 0
        ? { clientUpdatedAt: rec.clientUpdatedAt }
        : {}),
    });
  }

  const seenExpIds = new Set<string>();
  const expenses: Expense[] = [];
  for (let i = 0; i < rawExpenses.length; i++) {
    const item = rawExpenses[i];
    if (!item || typeof item !== 'object') {
      skippedRecords.push(`Expense #${i + 1}: invalid record object`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const title = asCleanString(rec.title ?? rec.name, LIMITS.title);
    const amount = Number(rec.amount);
    if (!title || !Number.isFinite(amount) || amount <= 0 || amount > LIMITS.maxAmount) {
      skippedRecords.push(`Expense #${i + 1}: missing title or invalid amount`);
      continue;
    }
    const id = asCleanId(rec.id, 'exp');
    if (seenExpIds.has(id)) {
      skippedRecords.push(`Expense "${title}": duplicate ID "${id}" skipped`);
      continue;
    }
    seenExpIds.add(id);
    expenses.push({
      id,
      ownerId,
      title,
      category: asCleanCategory(rec.category),
      amount: roundCurrency2(amount),
      note: asCleanString(rec.note ?? rec.description, LIMITS.note),
      expenseDate: asCleanDate(rec.expenseDate ?? rec.date),
      ...(typeof rec.version === 'number' && Number.isInteger(rec.version) && rec.version >= 1
        ? { version: rec.version }
        : {}),
      ...(typeof rec.clientUpdatedAt === 'number' && Number.isFinite(rec.clientUpdatedAt) && rec.clientUpdatedAt >= 0
        ? { clientUpdatedAt: rec.clientUpdatedAt }
        : {}),
    });
  }

  const seenTrashIds = new Set<string>();
  const trash: TrashItem[] = [];
  for (let i = 0; i < rawTrash.length; i++) {
    const item = rawTrash[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawType = rec.itemType;
    const itemType: TrashItem['itemType'] =
      rawType === 'supplier' || rawType === 'entry' || rawType === 'expense' ? rawType : 'customer';
    const title = asCleanString(rec.title, LIMITS.title);
    const payloadJson = typeof rec.payloadJson === 'string' ? rec.payloadJson : '';
    if (!title || payloadJson.length < 2 || payloadJson.length > 500000) {
      skippedRecords.push(`Trash #${i + 1}: invalid snapshot`);
      continue;
    }
    const id = asCleanId(rec.id, 'trash');
    if (seenTrashIds.has(id)) continue;
    seenTrashIds.add(id);
    const amount = Number(rec.amount);
    trash.push({
      id,
      ownerId,
      itemType,
      itemId: asCleanId(rec.itemId, 'item'),
      title,
      subtitle: asCleanString(rec.subtitle, 200),
      amount: Number.isFinite(amount) ? Math.max(-LIMITS.maxAmount, Math.min(LIMITS.maxAmount, roundCurrency2(amount))) : 0,
      entryCount: Number.isFinite(Number(rec.entryCount)) ? Math.max(0, Math.min(10000, Math.floor(Number(rec.entryCount)))) : 0,
      deletedDate: asCleanDate(rec.deletedDate),
      payloadJson,
    });
  }

  return {
    backup: {
      version: 2,
      app: 'rooh-e-rawah-khata',
      exportedAt: new Date().toISOString(),
      shopName: asCleanString(parsed.shopName, LIMITS.shopName) || 'Rooh e Rawah',
      ownerPhone: asCleanString(parsed.ownerPhone, LIMITS.phone),
      customers,
      suppliers,
      entries,
      expenses,
      trash,
    },
    skippedRecords,
  };
}

export function parseBackupJson(rawText: string, ownerId: string): KhataBackup {
  return parseBackupJsonDetailed(rawText, ownerId).backup;
}
