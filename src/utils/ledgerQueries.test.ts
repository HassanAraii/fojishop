import assert from 'node:assert/strict';
import test from 'node:test';
import type { Customer, LedgerEntry, Supplier } from '../types/khata';
import {
  buildPartyBalanceMap,
  calculatePartyTotals,
  compareEntriesDesc,
  filterEntriesLocal,
  looksLikeTransactionId,
  paginateEntriesByCursor,
  paginateParties,
  sumPositiveBalances,
  txTypeFilterToConstraints,
  type EntryCursor,
} from './ledgerQueries';

const OWNER_ID = 'uid_scale_test';
const NUM_CUSTOMERS = 5_000;
const NUM_SUPPLIERS = 1_000;
const NUM_ENTRIES = 50_000;
const SAME_DATE_BURST_COUNT = 2_500;
const SAME_DATE_BURST_DAY = '2026-06-15';

function isoDayOffset(baseUtcMs: number, offsetDays: number): string {
  const d = new Date(baseUtcMs + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function buildScaleDataset(): {
  customers: Customer[];
  suppliers: Supplier[];
  entries: LedgerEntry[];
  sortedEntries: LedgerEntry[];
  expectedCustomerPaise: Map<string, number>;
  expectedSupplierPaise: Map<string, number>;
} {
  const baseMs = Date.UTC(2024, 0, 1);
  const customers: Customer[] = [];
  const suppliers: Supplier[] = [];
  const entries: LedgerEntry[] = [];
  const expectedCustomerPaise = new Map<string, number>();
  const expectedSupplierPaise = new Map<string, number>();

  for (let i = 0; i < NUM_CUSTOMERS; i++) {
    const id = `cust_${i}`;
    const openingPaise = i % 5 === 0 ? (i % 100) * 100 + 25 : 0; // decimal .25 opening balances
    const phoneSuffix = String(1_000_000 + i).padStart(7, '0');
    const phone =
      i === 42
        ? '0300-1234567'
        : `03${String(i % 45).padStart(2, '0')}-${phoneSuffix}`;
    customers.push({
      id,
      ownerId: OWNER_ID,
      name: i === 42 ? 'Tariq Mahmood' : `Customer ${i}`,
      phone,
      cnic: '',
      address: '',
      openingBalance: openingPaise / 100,
      isInactive: i % 50 === 0,
      notes: '',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });
    expectedCustomerPaise.set(id, openingPaise);
  }

  for (let i = 0; i < NUM_SUPPLIERS; i++) {
    const id = `supp_${i}`;
    const openingPaise = i % 4 === 0 ? (i % 200) * 100 + 50 : 0;
    suppliers.push({
      id,
      ownerId: OWNER_ID,
      name: i === 7 ? 'Al-Noor Flour Mills' : `Supplier ${i}`,
      company: i === 7 ? 'Al-Noor Traders' : `Company ${i % 40}`,
      phone: i === 7 ? '0321-7654321' : `0321-${String(2_000_000 + i).padStart(7, '0')}`,
      notes: '',
      openingBalance: openingPaise / 100,
      isInactive: false,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });
    expectedSupplierPaise.set(id, openingPaise);
  }

  for (let i = 0; i < NUM_ENTRIES; i++) {
    // 0 -> oldest (2024-01-01), 49999 -> newest (2026-12-26 area), middle burst shares SAME_DATE_BURST_DAY
    let entryDate: string;
    if (i === 0) {
      entryDate = '2024-01-01';
    } else if (i === 45) {
      entryDate = '2024-01-12';
    } else if (i >= 20_000 && i < 20_000 + SAME_DATE_BURST_COUNT) {
      entryDate = SAME_DATE_BURST_DAY;
    } else if (i === NUM_ENTRIES - 1) {
      entryDate = '2026-12-26';
    } else {
      entryDate = isoDayOffset(baseMs, i % 1_050);
    }

    const isCustomer = i === 45 ? true : i === 50 ? false : i % 5 !== 0;
    const partyType = isCustomer ? 'customer' : 'supplier';
    const partyIndex = isCustomer
      ? i === 45
        ? 42
        : i % NUM_CUSTOMERS
      : i === 50
        ? 7
        : i % NUM_SUPPLIERS;
    const partyId = isCustomer ? `cust_${partyIndex}` : `supp_${partyIndex}`;
    const isPayment = i % 3 === 0;
    const entryType = isCustomer
      ? isPayment
        ? 'payment'
        : 'udhaar'
      : isPayment
        ? 'payment'
        : 'purchase';

    // Include decimal paise (.10, .20, .75) to catch float drift
    const amountPaise = ((i % 750) + 1) * 100 + (i % 3 === 0 ? 10 : i % 3 === 1 ? 20 : 75);
    const id = `ent_${i}`;

    if (isCustomer) {
      const cur = expectedCustomerPaise.get(partyId) ?? 0;
      expectedCustomerPaise.set(partyId, cur + (entryType === 'udhaar' ? amountPaise : -amountPaise));
    } else {
      const cur = expectedSupplierPaise.get(partyId) ?? 0;
      expectedSupplierPaise.set(partyId, cur + (entryType === 'purchase' ? amountPaise : -amountPaise));
    }

    entries.push({
      id,
      ownerId: OWNER_ID,
      partyType,
      partyId,
      entryType,
      amount: amountPaise / 100,
      entryDate,
      note: i === 45 ? 'Old invoice #45 rice bag' : `Entry ${i}`,
      items: [],
      createdAt: `${entryDate}T10:00:00.000Z`,
      updatedAt: `${entryDate}T10:00:00.000Z`,
    });
  }

  const sortedEntries = [...entries].sort(compareEntriesDesc);
  return {
    customers,
    suppliers,
    entries,
    sortedEntries,
    expectedCustomerPaise,
    expectedSupplierPaise,
  };
}

const dataset = buildScaleDataset();

test('50k scale: exact transaction ID search finds old #45, oldest, and newest entries', () => {
  const t0 = performance.now();
  const r45 = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    entryId: 'ent_45',
  });
  const elapsed45 = performance.now() - t0;

  assert.equal(r45.length, 1);
  assert.equal(r45[0].id, 'ent_45');
  assert.equal(r45[0].partyId, 'cust_42');
  assert.equal(r45[0].entryDate, '2024-01-12');

  const rOldest = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    entryId: 'ent_0',
  });
  assert.equal(rOldest.length, 1);
  assert.equal(rOldest[0].entryDate, '2024-01-01');

  const rNewest = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    entryId: 'ent_49999',
  });
  assert.equal(rNewest.length, 1);
  assert.equal(rNewest[0].entryDate, '2026-12-26');

  assert.equal(looksLikeTransactionId('ent_45'), true);
  assert.equal(looksLikeTransactionId('03001234567'), false);
  assert.ok(elapsed45 < 500, `Exact ID filter took too long: ${elapsed45.toFixed(1)}ms`);
  console.log(`[50k] exact ID search (ent_45): ${elapsed45.toFixed(1)}ms`);
});

test('50k scale: search by customer name and normalized Pakistan phone formats', () => {
  const byName = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    query: 'tariq mahmood',
  });
  assert.ok(byName.length > 0);
  assert.ok(byName.some((e) => e.id === 'ent_45'));
  assert.ok(byName.every((e) => e.partyType === 'customer' && e.partyId === 'cust_42'));

  const byDashed = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    query: '0300-1234567',
  });
  const byPlain = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    query: '03001234567',
  });
  const byIntl = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    query: '+923001234567',
  });

  assert.deepEqual(
    byDashed.map((e) => e.id),
    byName.map((e) => e.id)
  );
  assert.deepEqual(
    byPlain.map((e) => e.id),
    byName.map((e) => e.id)
  );
  assert.deepEqual(
    byIntl.map((e) => e.id),
    byName.map((e) => e.id)
  );
});

test('50k scale: search by supplier name', () => {
  const res = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    query: 'al-noor flour',
  });
  assert.ok(res.length > 0);
  assert.ok(res.every((e) => e.partyType === 'supplier' && e.partyId === 'supp_7'));
});

test('50k scale: date range and all 4 transaction type filters', () => {
  const inRange = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    fromDate: '2026-06-15',
    toDate: '2026-06-15',
  });
  assert.ok(inRange.length >= SAME_DATE_BURST_COUNT);
  assert.ok(inRange.every((e) => e.entryDate === '2026-06-15'));

  const oldRange = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    fromDate: '2024-01-01',
    toDate: '2024-01-12',
  });
  assert.ok(oldRange.some((e) => e.id === 'ent_0'));
  assert.ok(oldRange.some((e) => e.id === 'ent_45'));

  for (const txType of ['udhaar', 'customer_payment', 'purchase', 'supplier_payment'] as const) {
    const expected = txTypeFilterToConstraints(txType);
    const filtered = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
      txType,
    });
    assert.ok(filtered.length > 0, `Expected matches for ${txType}`);
    assert.ok(
      filtered.every(
        (e) => e.partyType === expected.partyType && e.entryType === expected.entryType
      ),
      `Type mismatch for ${txType}`
    );
  }
});

test('50k scale: cursor pagination across 2,500 identical-date entries (0 dupes, 0 skips)', () => {
  const burst = dataset.sortedEntries.filter((e) => e.entryDate === SAME_DATE_BURST_DAY);
  const expectedTotal = burst.length;
  assert.ok(expectedTotal >= SAME_DATE_BURST_COUNT);

  for (const pageSize of [50, 100]) {
    let cursor: EntryCursor | null = null;
    const seenIds = new Set<string>();
    let pages = 0;

    while (true) {
      const page = paginateEntriesByCursor(burst, cursor, pageSize);
      pages += 1;
      for (const item of page.items) {
        assert.equal(seenIds.has(item.id), false, `Duplicate ID across cursor pages: ${item.id}`);
        seenIds.add(item.id);
      }
      if (!page.hasNext) break;
      assert.ok(page.nextCursor !== null);
      cursor = page.nextCursor;
      assert.ok(pages < 200, 'Pagination loop did not terminate');
    }

    assert.equal(seenIds.size, expectedTotal, `Skipped rows with pageSize=${pageSize}`);
    assert.equal(pages, Math.ceil(expectedTotal / pageSize));
  }
});

test('50k scale: full 50,000-entry cursor walk yields exactly 50,000 unique rows', () => {
  const t0 = performance.now();
  let cursor: EntryCursor | null = null;
  const seen = new Set<string>();
  let pages = 0;
  let prev: LedgerEntry | null = null;

  while (true) {
    const res = paginateEntriesByCursor(dataset.sortedEntries, cursor, 100);
    pages += 1;
    for (const item of res.items) {
      assert.equal(seen.has(item.id), false, `Duplicate ID: ${item.id}`);
      if (prev) {
        assert.ok(compareEntriesDesc(prev, item) < 0, `Sort violation between ${prev.id} and ${item.id}`);
      }
      prev = item;
      seen.add(item.id);
    }
    if (!res.hasNext) break;
    cursor = res.nextCursor;
  }

  const elapsed = performance.now() - t0;
  assert.equal(pages, 500);
  assert.equal(seen.size, NUM_ENTRIES);
  console.log(`[50k] full cursor walk (500 pages x 100): ${elapsed.toFixed(1)}ms`);
});

test('50k scale: O(N+M) balance map & integer-paise totals match reference even with duplicates', () => {
  // Inject duplicate entry IDs to verify deduplication prevents double-counting
  const entriesWithDupes = [
    ...dataset.entries,
    dataset.entries[0],
    dataset.entries[45],
    dataset.entries[20_000],
    dataset.entries[49_999],
  ];

  const t0 = performance.now();
  const custMap = buildPartyBalanceMap(entriesWithDupes, 'customer', dataset.customers);
  const suppMap = buildPartyBalanceMap(entriesWithDupes, 'supplier', dataset.suppliers);
  const elapsed = performance.now() - t0;

  assert.equal(custMap.size, NUM_CUSTOMERS);
  assert.equal(suppMap.size, NUM_SUPPLIERS);

  let expectedCustPosPaise = 0;
  for (const [id, expectedPaise] of dataset.expectedCustomerPaise.entries()) {
    assert.equal(custMap.get(id), expectedPaise / 100, `Customer mismatch for ${id}`);
    if (expectedPaise > 0) expectedCustPosPaise += expectedPaise;
  }

  let expectedSuppPosPaise = 0;
  for (const [id, expectedPaise] of dataset.expectedSupplierPaise.entries()) {
    assert.equal(suppMap.get(id), expectedPaise / 100, `Supplier mismatch for ${id}`);
    if (expectedPaise > 0) expectedSuppPosPaise += expectedPaise;
  }

  assert.equal(sumPositiveBalances(custMap.values()), expectedCustPosPaise / 100);
  assert.equal(sumPositiveBalances(suppMap.values()), expectedSuppPosPaise / 100);

  // Verify single-party calculatePartyTotals matches map + handles decimal precision
  const cust42Totals = calculatePartyTotals(
    entriesWithDupes,
    'customer',
    'cust_42',
    dataset.customers[42].openingBalance
  );
  assert.equal(cust42Totals.balance, custMap.get('cust_42'));
  assert.ok(cust42Totals.entryCount >= 1);

  assert.ok(elapsed < 500, `Balance map took too long: ${elapsed.toFixed(1)}ms`);
  console.log(`[50k] buildPartyBalanceMap (5k cust + 1k supp + 50k tx): ${elapsed.toFixed(1)}ms`);
});

test('5k customers: paginateParties has no 500-record cap', () => {
  const seen = new Set<string>();
  const totalPages = Math.ceil(NUM_CUSTOMERS / 50);
  for (let p = 0; p < totalPages; p++) {
    const res = paginateParties(dataset.customers, p, 50);
    assert.equal(res.totalMatched, NUM_CUSTOMERS);
    assert.equal(res.totalPages, 100);
    assert.equal(res.rangeStart, p * 50 + 1);
    assert.equal(res.rangeEnd, (p + 1) * 50);
    assert.equal(res.hasPrev, p > 0);
    assert.equal(res.hasNext, p + 1 < 100);
    for (const c of res.items) seen.add(c.id);
  }
  assert.equal(seen.size, NUM_CUSTOMERS);
});

test('simulated offline partial cache vs online cloud dataset & idempotent delta merge', () => {
  // Simulate a device that only cached the newest 1,000 entries before going offline
  const partialCache = dataset.sortedEntries.slice(0, 1_000);

  const offlineOldSearch = filterEntriesLocal(partialCache, dataset.customers, dataset.suppliers, {
    entryId: 'ent_45',
  });
  const onlineOldSearch = filterEntriesLocal(dataset.entries, dataset.customers, dataset.suppliers, {
    entryId: 'ent_45',
  });
  assert.equal(offlineOldSearch.length, 0, 'Partial cache must not falsely contain uncached old tx');
  assert.equal(onlineOldSearch.length, 1, 'Full cloud dataset must return ent_45');

  // Simulate reconnecting and merging the full/delta records by ID (idempotent upsert)
  const byId = new Map<string, LedgerEntry>();
  for (const e of partialCache) byId.set(e.id, e);
  for (const e of dataset.entries) byId.set(e.id, e); // delta sync overwrites by ID, never duplicates
  const merged = Array.from(byId.values());

  assert.equal(merged.length, NUM_ENTRIES);
  const mergedSearch = filterEntriesLocal(merged, dataset.customers, dataset.suppliers, {
    entryId: 'ent_45',
  });
  assert.equal(mergedSearch.length, 1);

  const oldestSearch = filterEntriesLocal(merged, dataset.customers, dataset.suppliers, {
    entryId: 'ent_0',
  });
  assert.equal(oldestSearch.length, 1);
});
