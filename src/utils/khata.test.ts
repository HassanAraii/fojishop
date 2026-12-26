import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSinglePartyBackup,
  buildWhatsAppReminderUrl,
  calculateItemsTotal,
  calculatePartyBalance,
  calculateSummaryTotals,
  calculateTodayStats,
  chunkArray,
  dedupeEntries,
  hasConcurrentConflict,
  mergeUniqueById,
  normalizePakistanPhone,
  parseBackupJson,
  parseBackupJsonDetailed,
  sanitizeItems,
} from './khata';
import type { Customer, Expense, LedgerEntry, Supplier } from '../types/khata';

const sampleCustomers: Customer[] = [
  {
    id: 'cust_1',
    ownerId: 'u1',
    name: 'Tariq Mahmood',
    phone: '0300-1234567',
    cnic: '35202-1234567-1',
    address: 'Main Bazaar',
    notes: '',
    isInactive: false,
  },
];

const sampleSuppliers: Supplier[] = [
  {
    id: 'supp_1',
    ownerId: 'u1',
    name: 'Al-Noor Distributors',
    phone: '03219876543',
    company: 'Al-Noor Foods',
    notes: '',
    isInactive: false,
  },
];

const sampleEntries: LedgerEntry[] = [
  {
    id: 'ent_1',
    ownerId: 'u1',
    partyType: 'customer',
    partyId: 'cust_1',
    entryType: 'udhaar',
    amount: 2500,
    items: [{ name: 'Flour 20kg', qty: 1, rate: 2500 }],
    note: '',
    entryDate: '2026-12-20',
  },
  {
    id: 'ent_2',
    ownerId: 'u1',
    partyType: 'customer',
    partyId: 'cust_1',
    entryType: 'payment',
    amount: 1000,
    items: [],
    note: 'Partial payment',
    entryDate: '2026-12-22',
  },
  {
    id: 'ent_3',
    ownerId: 'u1',
    partyType: 'supplier',
    partyId: 'supp_1',
    entryType: 'purchase',
    amount: 8000,
    items: [],
    note: 'Stock delivery',
    entryDate: '2026-12-21',
  },
  {
    id: 'ent_4',
    ownerId: 'u1',
    partyType: 'supplier',
    partyId: 'supp_1',
    entryType: 'payment',
    amount: 3000,
    items: [],
    note: '',
    entryDate: '2026-12-23',
  },
];

const sampleExpenses: Expense[] = [
  {
    id: 'exp_1',
    ownerId: 'u1',
    title: 'Shop electricity',
    category: 'Electricity & Bills',
    amount: 4500,
    note: '',
    expenseDate: '2026-12-15',
  },
  {
    id: 'exp_2',
    ownerId: 'u1',
    title: 'Previous month rent',
    category: 'Rent',
    amount: 15000,
    note: '',
    expenseDate: '2026-11-01',
  },
];

test('calculateItemsTotal sums valid saman rows accurately', () => {
  const total = calculateItemsTotal([
    { name: 'Sugar', qty: 2, rate: 150 },
    { name: 'Oil', qty: 1.5, rate: 520 },
  ]);
  assert.equal(total, 1080);
});

test('calculatePartyBalance handles customer udhaar/payment and supplier purchase/payment', () => {
  assert.equal(calculatePartyBalance(sampleEntries, 'customer', 'cust_1'), 1500);
  assert.equal(calculatePartyBalance(sampleEntries, 'supplier', 'supp_1'), 5000);
});

test('calculateSummaryTotals aggregates receivables, payables, and expenses without cash sales', () => {
  const totals = calculateSummaryTotals(
    sampleCustomers,
    sampleSuppliers,
    sampleEntries,
    sampleExpenses,
    '2026-12'
  );
  assert.equal(totals.totalReceivable, 1500);
  assert.equal(totals.pendingCustomers, 1);
  assert.equal(totals.totalPayable, 5000);
  assert.equal(totals.pendingSuppliers, 1);
  assert.equal(totals.totalExpenses, 19500);
  assert.equal(totals.monthlyExpenses, 4500);
  assert.equal(totals.netPosition, -3500);
});

test('normalizePakistanPhone formats local and international PK numbers', () => {
  assert.equal(normalizePakistanPhone('0300-1234567'), '923001234567');
  assert.equal(normalizePakistanPhone('+92 321 9876543'), '923219876543');
  assert.equal(normalizePakistanPhone('3001234567'), '923001234567');
  assert.equal(normalizePakistanPhone(''), null);
});

test('buildWhatsAppReminderUrl encodes Pakistani number and message', () => {
  const url = buildWhatsAppReminderUrl({
    phone: '0300-1234567',
    partyName: 'Tariq',
    balance: 1500,
    shopName: 'Rooh e Rawah',
    partyType: 'customer',
  });
  assert.ok(url?.startsWith('https://wa.me/923001234567?text='));
  assert.ok(decodeURIComponent(url || '').includes('Rs 1,500'));
});

test('sanitizeItems strips invalid rows and enforces max count', () => {
  const cleaned = sanitizeItems([
    { name: 'Tea', qty: 2, rate: 450 },
    { name: '', qty: 1, rate: 100 },
    { name: 'Broken', qty: -2, rate: 100 },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].name, 'Tea');
});

test('parseBackupJson round-trips single party and full backups safely', () => {
  const backup = buildSinglePartyBackup({
    shopName: 'Rooh e Rawah',
    partyType: 'customer',
    party: sampleCustomers[0],
    entries: sampleEntries,
  });
  const parsed = parseBackupJson(JSON.stringify(backup), 'new_owner');
  assert.equal(parsed.customers.length, 1);
  assert.equal(parsed.customers[0].ownerId, 'new_owner');
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.suppliers.length, 0);
});

test('parseBackupJson rejects malformed JSON', () => {
  assert.throws(() => parseBackupJson('{not-json', 'u1'));
});

test('calculateTodayStats sums today customer receipts and supplier payments plus expenses', () => {
  const stats = calculateTodayStats(
    [
      ...sampleEntries,
      {
        id: 'ent_today_recv',
        ownerId: 'u1',
        partyType: 'customer',
        partyId: 'cust_1',
        entryType: 'payment',
        amount: 700,
        items: [],
        note: '',
        entryDate: '2026-12-25',
      },
      {
        id: 'ent_today_paid',
        ownerId: 'u1',
        partyType: 'supplier',
        partyId: 'supp_1',
        entryType: 'payment',
        amount: 1200,
        items: [],
        note: '',
        entryDate: '2026-12-25',
      },
    ],
    [
      ...sampleExpenses,
      {
        id: 'exp_today',
        ownerId: 'u1',
        title: 'Tea',
        category: 'Tea & Food',
        amount: 300,
        note: '',
        expenseDate: '2026-12-25',
      },
    ],
    '2026-12-25'
  );
  assert.equal(stats.todayReceived, 700);
  assert.equal(stats.todaySupplierPaid, 1200);
  assert.equal(stats.todayExpenses, 300);
  assert.equal(stats.todayPaidAndExpense, 1500);
});

test('financial math uses integer paise precision and openingBalance accurately', () => {
  const preciseEntries: LedgerEntry[] = [
    {
      id: 'ent_p1',
      ownerId: 'u1',
      partyType: 'customer',
      partyId: 'cust_1',
      entryType: 'udhaar',
      amount: 100.1,
      items: [],
      note: '',
      entryDate: '2026-12-25',
    },
    {
      id: 'ent_p2',
      ownerId: 'u1',
      partyType: 'customer',
      partyId: 'cust_1',
      entryType: 'udhaar',
      amount: 200.2,
      items: [],
      note: '',
      entryDate: '2026-12-25',
    },
    {
      id: 'ent_p3',
      ownerId: 'u1',
      partyType: 'customer',
      partyId: 'cust_1',
      entryType: 'payment',
      amount: 50.05,
      items: [],
      note: '',
      entryDate: '2026-12-25',
    },
  ];
  assert.equal(calculatePartyBalance(preciseEntries, 'customer', 'cust_1', 1000.25), 1250.5);
  assert.equal(
    calculateItemsTotal([
      { name: 'Item A', qty: 1, rate: 0.1 },
      { name: 'Item B', qty: 1, rate: 0.2 },
    ]),
    0.3
  );
});

test('duplicate entry IDs are counted exactly once across all calculations', () => {
  const duplicated = [sampleEntries[0], sampleEntries[0], sampleEntries[1]];
  assert.equal(dedupeEntries(duplicated).length, 2);
  assert.equal(calculatePartyBalance(duplicated, 'customer', 'cust_1'), 1500);
  const totals = calculateSummaryTotals(sampleCustomers, sampleSuppliers, duplicated, []);
  assert.equal(totals.totalReceivable, 1500);
  const today = calculateTodayStats(
    [
      {
        id: 'dup_pay',
        ownerId: 'u1',
        partyType: 'customer',
        partyId: 'cust_1',
        entryType: 'payment',
        amount: 500,
        items: [],
        note: '',
        entryDate: '2026-12-26',
      },
      {
        id: 'dup_pay',
        ownerId: 'u1',
        partyType: 'customer',
        partyId: 'cust_1',
        entryType: 'payment',
        amount: 500,
        items: [],
        note: '',
        entryDate: '2026-12-26',
      },
    ],
    [],
    '2026-12-26'
  );
  assert.equal(today.todayReceived, 500);
});

test('scale test: 1,000+ customers, 1,000+ suppliers, and 2,500+ entries compute accurately without cap', () => {
  const manyCustomers: Customer[] = [];
  const manySuppliers: Supplier[] = [];
  const manyEntries: LedgerEntry[] = [];

  for (let i = 0; i < 1050; i++) {
    manyCustomers.push({
      id: `c_${i}`,
      ownerId: 'u1',
      name: `Customer ${i}`,
      phone: '',
      cnic: '',
      address: '',
      notes: '',
      isInactive: false,
      openingBalance: i === 1049 ? 250 : 0,
    });
    manySuppliers.push({
      id: `s_${i}`,
      ownerId: 'u1',
      name: `Supplier ${i}`,
      phone: '',
      company: '',
      notes: '',
      isInactive: false,
    });
  }

  for (let i = 0; i < 1050; i++) {
    manyEntries.push({
      id: `ce_${i}`,
      ownerId: 'u1',
      partyType: 'customer',
      partyId: `c_${i}`,
      entryType: 'udhaar',
      amount: 100,
      items: [],
      note: '',
      entryDate: '2026-12-20',
    });
    manyEntries.push({
      id: `se_${i}`,
      ownerId: 'u1',
      partyType: 'supplier',
      partyId: `s_${i}`,
      entryType: 'purchase',
      amount: 200,
      items: [],
      note: '',
      entryDate: '2026-12-20',
    });
  }
  for (let i = 0; i < 500; i++) {
    manyEntries.push({
      id: `cp_${i}`,
      ownerId: 'u1',
      partyType: 'customer',
      partyId: `c_${i}`,
      entryType: 'payment',
      amount: 40,
      items: [],
      note: '',
      entryDate: '2026-12-21',
    });
  }

  assert.equal(manyEntries.length, 2600);
  const summary = calculateSummaryTotals(manyCustomers, manySuppliers, manyEntries, []);
  // 1050 * 100 - 500 * 40 + 250 opening balance = 105000 - 20000 + 250 = 85250
  assert.equal(summary.totalReceivable, 85250);
  assert.equal(summary.pendingCustomers, 1050);
  assert.equal(summary.totalPayable, 210000);
  assert.equal(summary.pendingSuppliers, 1050);
});

test('chunkArray splits large batch operations into safe <=400 chunks and mergeUniqueById deduplicates', () => {
  const big = Array.from({ length: 950 }, (_, i) => ({ id: `id_${i}`, val: i }));
  const chunks = chunkArray(big, 400);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 400);
  assert.equal(chunks[1].length, 400);
  assert.equal(chunks[2].length, 150);

  const merged = mergeUniqueById(
    [{ id: 'a', val: 1 }, { id: 'b', val: 2 }],
    [{ id: 'b', val: 20 }, { id: 'c', val: 3 }]
  );
  assert.equal(merged.length, 3);
  assert.equal(merged.find((x) => x.id === 'b')?.val, 20);
});

test('hasConcurrentConflict detects version and timestamp divergence', () => {
  assert.equal(
    hasConcurrentConflict({ baseVersion: 2, serverVersion: 2, baseUpdatedAt: 100, serverUpdatedAt: 100 }),
    false
  );
  assert.equal(
    hasConcurrentConflict({ baseVersion: 1, serverVersion: 2, baseUpdatedAt: 100, serverUpdatedAt: 100 }),
    true
  );
  assert.equal(
    hasConcurrentConflict({ baseVersion: 2, serverVersion: 2, baseUpdatedAt: 100, serverUpdatedAt: 250 }),
    true
  );
});

test('parseBackupJsonDetailed reports skipped/orphan/duplicate records and keeps IDs + trash on re-import', () => {
  const raw = JSON.stringify({
    shopName: 'Rooh e Rawah',
    customers: [
      { id: 'c1', name: 'Amir', phone: '03001234567', openingBalance: 500.5 },
      { id: 'c1', name: 'Amir duplicate', phone: '' },
      { id: 'c_bad', name: '' },
    ],
    entries: [
      { id: 'e1', partyType: 'customer', partyId: 'c1', entryType: 'udhaar', amount: 1000, entryDate: '2026-12-20' },
      { id: 'e_orphan', partyType: 'customer', partyId: 'missing_cust', entryType: 'udhaar', amount: 500, entryDate: '2026-12-20' },
      { id: 'e_bad_amt', partyType: 'customer', partyId: 'c1', entryType: 'udhaar', amount: -50, entryDate: '2026-12-20' },
    ],
    trash: [
      {
        id: 't1',
        itemType: 'expense',
        itemId: 'ex1',
        title: 'Old bill',
        subtitle: 'Deleted',
        amount: 200,
        entryCount: 0,
        deletedDate: '2026-12-21',
        payloadJson: JSON.stringify({ expense: { id: 'ex1', title: 'Old bill', amount: 200 } }),
      },
    ],
  });

  const first = parseBackupJsonDetailed(raw, 'owner_1');
  assert.equal(first.backup.customers.length, 1);
  assert.equal(first.backup.customers[0].openingBalance, 500.5);
  assert.equal(first.backup.entries.length, 1);
  assert.equal(first.backup.trash?.length, 1);
  assert.equal(first.skippedRecords.length, 4);

  // Re-importing the parsed output is idempotent and preserves IDs
  const second = parseBackupJsonDetailed(JSON.stringify(first.backup), 'owner_1');
  assert.equal(second.backup.customers[0].id, 'c1');
  assert.equal(second.backup.entries[0].id, 'e1');
  assert.equal(second.backup.trash?.[0].id, 't1');
  assert.equal(second.skippedRecords.length, 0);
});
