import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BACKUP_GRACE_PERIOD_MS,
  buildCompleteKhataBackup,
  buildDatedBackupFileName,
  createInitialBackupScheduleState,
  ensureUniqueBackupFileName,
  evaluateBackupSchedule,
  MAX_BACKUP_HISTORY,
  recordFailedBackupState,
  recordSuccessfulBackupState,
  shouldAttemptAutomaticBackup,
  WEEKLY_BACKUP_INTERVAL_MS,
} from './backupScheduler';
import { parseBackupJsonDetailed } from './khata';
import type { BackupHistoryEntry } from '../types/khata';

function makeEntry(overrides: Partial<BackupHistoryEntry> = {}): BackupHistoryEntry {
  return {
    id: 'bk_1',
    timestamp: '2026-12-28T10:00:00.000Z',
    fileName: 'Rooh-e-Rawah-2026-12-28-100000.json',
    type: 'manual',
    status: 'completed',
    destination: 'Browser Download',
    sizeBytes: 1024,
    error: null,
    ...overrides,
  };
}

test('buildDatedBackupFileName produces unique timestamped JSON names matching requested pattern', () => {
  const d1 = new Date(2026, 11, 28, 20, 30, 0);
  const d2 = new Date(2026, 11, 28, 20, 30, 5);
  assert.equal(buildDatedBackupFileName('Rooh e Rawah', d1), 'Rooh-e-Rawah-2026-12-28-203000.json');
  assert.equal(buildDatedBackupFileName('Rooh e Rawah', d2), 'Rooh-e-Rawah-2026-12-28-203005.json');
  assert.notEqual(
    buildDatedBackupFileName('Rooh e Rawah', d1),
    buildDatedBackupFileName('Rooh e Rawah', d2)
  );
});

test('ensureUniqueBackupFileName never overwrites existing files with identical timestamp', () => {
  const base = 'Rooh-e-Rawah-2026-12-28-203000.json';
  assert.equal(ensureUniqueBackupFileName(base, []), base);
  assert.equal(
    ensureUniqueBackupFileName(base, [base]),
    'Rooh-e-Rawah-2026-12-28-203000-2.json'
  );
  assert.equal(
    ensureUniqueBackupFileName(base, [base, 'Rooh-e-Rawah-2026-12-28-203000-2.json']),
    'Rooh-e-Rawah-2026-12-28-203000-3.json'
  );
});

test('weekly schedule lifecycle: ok -> due (24h grace) -> overdue (auto attempt)', () => {
  const t0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const state = createInitialBackupScheduleState(t0);

  // Day 3: up to date, no reminder, no auto backup
  const day3 = evaluateBackupSchedule(state, t0 + 3 * 24 * 60 * 60 * 1000);
  assert.equal(day3.status, 'ok');
  assert.equal(shouldAttemptAutomaticBackup(state, t0 + 3 * 24 * 60 * 60 * 1000), false);

  // Day 7: due, 24h grace period active, reminder exact copy, NO auto backup yet
  const day7 = evaluateBackupSchedule(state, t0 + WEEKLY_BACKUP_INTERVAL_MS);
  assert.equal(day7.status, 'due');
  assert.equal(day7.message, 'Your weekly shop backup is due.');
  assert.equal(day7.graceRemainingMs, BACKUP_GRACE_PERIOD_MS);
  assert.equal(shouldAttemptAutomaticBackup(state, t0 + WEEKLY_BACKUP_INTERVAL_MS), false);

  // Day 7 + 23h: still in grace period
  const almostOverdue = evaluateBackupSchedule(
    state,
    t0 + WEEKLY_BACKUP_INTERVAL_MS + BACKUP_GRACE_PERIOD_MS - 1000
  );
  assert.equal(almostOverdue.status, 'due');
  assert.equal(
    shouldAttemptAutomaticBackup(state, t0 + WEEKLY_BACKUP_INTERVAL_MS + BACKUP_GRACE_PERIOD_MS - 1000),
    false
  );

  // Day 8: overdue — auto backup eligible
  const day8 = evaluateBackupSchedule(state, t0 + WEEKLY_BACKUP_INTERVAL_MS + BACKUP_GRACE_PERIOD_MS);
  assert.equal(day8.status, 'overdue');
  assert.equal(
    shouldAttemptAutomaticBackup(state, t0 + WEEKLY_BACKUP_INTERVAL_MS + BACKUP_GRACE_PERIOD_MS),
    true
  );
});

test('successful manual backup within grace period cancels pending automatic backup', () => {
  const t0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const state = createInitialBackupScheduleState(t0);
  const manualTime = t0 + WEEKLY_BACKUP_INTERVAL_MS + 2 * 60 * 60 * 1000; // 2h into grace

  const updated = recordSuccessfulBackupState(
    state,
    makeEntry({ type: 'manual', timestamp: new Date(manualTime).toISOString() }),
    manualTime
  );

  assert.equal(updated.lastSuccessfulBackupAt, new Date(manualTime).toISOString());
  assert.equal(updated.nextBackupDueAt, new Date(manualTime + WEEKLY_BACKUP_INTERVAL_MS).toISOString());
  assert.equal(updated.lastAutoAttemptForDueAt, null);

  // Even 24 hours after original due date, auto backup must NOT run!
  const originalGraceEnd = t0 + WEEKLY_BACKUP_INTERVAL_MS + BACKUP_GRACE_PERIOD_MS + 1000;
  assert.equal(evaluateBackupSchedule(updated, originalGraceEnd).status, 'ok');
  assert.equal(shouldAttemptAutomaticBackup(updated, originalGraceEnd), false);
});

test('failed automatic backup preserves overdue state, does not update lastSuccessfulBackupAt, and prevents tight retry loop', () => {
  const t0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const state = createInitialBackupScheduleState(t0);
  const overdueAt = t0 + WEEKLY_BACKUP_INTERVAL_MS + BACKUP_GRACE_PERIOD_MS + 60_000;

  const failed = recordFailedBackupState(
    state,
    makeEntry({
      id: 'bk_fail',
      type: 'automatic',
      status: 'failed',
      destination: 'Folder: Backups',
      error: 'Permission required to write to backup folder.',
    }),
    true
  );

  assert.equal(failed.lastSuccessfulBackupAt, null);
  assert.equal(evaluateBackupSchedule(failed, overdueAt).status, 'overdue');
  assert.equal(shouldAttemptAutomaticBackup(failed, overdueAt), false);
  assert.equal(failed.history[0].status, 'failed');
});

test('disabling reminders stops reminders and automatic backups', () => {
  const t0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const state = { ...createInitialBackupScheduleState(t0), remindersEnabled: false };
  const overdueAt = t0 + WEEKLY_BACKUP_INTERVAL_MS + BACKUP_GRACE_PERIOD_MS + 10_000;

  assert.equal(evaluateBackupSchedule(state, overdueAt).status, 'disabled');
  assert.equal(shouldAttemptAutomaticBackup(state, overdueAt), false);
});

test('backup history caps at MAX_BACKUP_HISTORY and stores newest first', () => {
  let state = createInitialBackupScheduleState(Date.UTC(2026, 11, 1));
  for (let i = 1; i <= MAX_BACKUP_HISTORY + 5; i += 1) {
    state = recordSuccessfulBackupState(
      state,
      makeEntry({ id: `bk_${i}`, fileName: `backup-${i}.json` }),
      Date.UTC(2026, 11, i)
    );
  }
  assert.equal(state.history.length, MAX_BACKUP_HISTORY);
  assert.equal(state.history[0].id, `bk_${MAX_BACKUP_HISTORY + 5}`);
});

test('buildCompleteKhataBackup includes all records, item lines, trash, and round-trips safely through parseBackupJsonDetailed', () => {
  const backup = buildCompleteKhataBackup({
    shopName: 'Rooh e Rawah',
    ownerPhone: '03001234567',
    customers: [
      {
        id: 'cust_1',
        ownerId: 'u1',
        name: 'Ali',
        phone: '03001112233',
        cnic: '35202-1234567-1',
        address: 'Lahore',
        notes: '',
        isInactive: false,
        openingBalance: 500,
      },
      // Duplicate ID should be deduplicated cleanly
      {
        id: 'cust_1',
        ownerId: 'u1',
        name: 'Ali',
        phone: '03001112233',
        cnic: '35202-1234567-1',
        address: 'Lahore',
        notes: '',
        isInactive: false,
        openingBalance: 500,
      },
    ],
    suppliers: [
      {
        id: 'supp_1',
        ownerId: 'u1',
        name: 'Metro Traders',
        phone: '03214445566',
        company: 'Metro',
        notes: '',
        isInactive: false,
      },
    ],
    entries: [
      {
        id: 'ent_1',
        ownerId: 'u1',
        partyType: 'customer',
        partyId: 'cust_1',
        entryType: 'udhaar',
        amount: 2000,
        items: [{ name: 'Atta', qty: 1, rate: 2000 }],
        note: 'Full bag',
        entryDate: '2026-12-20',
      },
      {
        id: 'ent_2',
        ownerId: 'u1',
        partyType: 'supplier',
        partyId: 'supp_1',
        entryType: 'purchase',
        amount: 10000,
        items: [{ name: 'Sugar', qty: 100, rate: 100 }],
        note: 'Stock in',
        entryDate: '2026-12-19',
      },
    ],
    expenses: [
      {
        id: 'exp_1',
        ownerId: 'u1',
        title: 'Tea',
        category: 'Tea & Food',
        amount: 200,
        note: '',
        expenseDate: '2026-12-20',
      },
    ],
    trash: [
      {
        id: 'tr_1',
        ownerId: 'u1',
        itemType: 'entry',
        itemId: 'ent_old',
        title: 'Old Entry',
        subtitle: 'Deleted',
        amount: 300,
        entryCount: 0,
        deletedDate: '2026-12-10',
        payloadJson: '{}',
      },
    ],
  });

  assert.equal(backup.customers.length, 1);
  assert.equal(backup.suppliers.length, 1);
  assert.equal(backup.entries.length, 2);
  assert.equal(backup.expenses.length, 1);
  assert.equal(backup.trash?.length, 1);

  const parsed = parseBackupJsonDetailed(JSON.stringify(backup), 'u1');
  assert.equal(parsed.backup.customers.length, 1);
  assert.equal(parsed.backup.suppliers.length, 1);
  assert.equal(parsed.backup.entries.length, 2);
  assert.equal(parsed.backup.entries[0].items[0].name, 'Atta');
  assert.equal(parsed.backup.expenses.length, 1);
  assert.equal(parsed.backup.trash?.length, 1);
  assert.equal(parsed.skippedRecords.length, 0);
});
