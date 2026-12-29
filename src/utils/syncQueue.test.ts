import assert from 'node:assert/strict';
import test from 'node:test';
import type { Customer, PendingSyncItem } from '../types/khata';
import {
  buildPendingItemId,
  computeSyncPhase,
  getSyncPhaseLabel,
  mergePendingQueueItem,
  overlayPendingOnRecords,
  shouldReplaceLocalWithCloud,
  sortPendingItemsForUpload,
} from './syncQueue';

const UID = 'uid_user_a';

test('mergePendingQueueItem coalesces create+update, cancels create+delete, keeps update+delete', () => {
  const createRes = mergePendingQueueItem(
    undefined,
    {
      ownerId: UID,
      collection: 'customers',
      recordId: 'cust_1',
      operation: 'create',
      payload: { name: 'Ali' },
    },
    1000
  );
  assert.equal(createRes.action, 'put');
  if (createRes.action !== 'put') return;
  assert.equal(createRes.item.id, buildPendingItemId(UID, 'customers', 'cust_1'));
  assert.equal(createRes.item.operation, 'create');

  // Offline edit before upload keeps operation as 'create' with updated payload (no duplicates!)
  const updateRes = mergePendingQueueItem(
    createRes.item,
    {
      ownerId: UID,
      collection: 'customers',
      recordId: 'cust_1',
      operation: 'update',
      payload: { name: 'Ali Khan' },
    },
    2000
  );
  assert.equal(updateRes.action, 'put');
  if (updateRes.action !== 'put') return;
  assert.equal(updateRes.item.operation, 'create');
  assert.equal(updateRes.item.payload.name, 'Ali Khan');

  // Deleting an un-uploaded create drops it from the queue completely
  const cancelRes = mergePendingQueueItem(
    updateRes.item,
    {
      ownerId: UID,
      collection: 'customers',
      recordId: 'cust_1',
      operation: 'delete',
      payload: {},
    },
    3000
  );
  assert.equal(cancelRes.action, 'delete');

  // Updating then deleting an existing cloud doc keeps operation='delete'
  const existingUpdate: PendingSyncItem = {
    id: buildPendingItemId(UID, 'customers', 'cust_2'),
    ownerId: UID,
    collection: 'customers',
    recordId: 'cust_2',
    operation: 'update',
    payload: { name: 'Old' },
    createdAtMs: 1000,
    updatedAtMs: 1000,
    attempts: 0,
    lastError: null,
  };
  const delExisting = mergePendingQueueItem(
    existingUpdate,
    {
      ownerId: UID,
      collection: 'customers',
      recordId: 'cust_2',
      operation: 'delete',
      payload: {},
    },
    2000
  );
  assert.equal(delExisting.action, 'put');
  if (delExisting.action === 'put') {
    assert.equal(delExisting.item.operation, 'delete');
  }
});

test('sortPendingItemsForUpload places customers/suppliers before entries and deletes last', () => {
  const items: PendingSyncItem[] = [
    {
      id: 'd1',
      ownerId: UID,
      collection: 'customers',
      recordId: 'c_del',
      operation: 'delete',
      payload: {},
      createdAtMs: 1,
      updatedAtMs: 1,
      attempts: 0,
      lastError: null,
    },
    {
      id: 'e1',
      ownerId: UID,
      collection: 'entries',
      recordId: 'ent_1',
      operation: 'create',
      payload: {},
      createdAtMs: 2,
      updatedAtMs: 2,
      attempts: 0,
      lastError: null,
    },
    {
      id: 'c1',
      ownerId: UID,
      collection: 'customers',
      recordId: 'cust_1',
      operation: 'create',
      payload: {},
      createdAtMs: 3,
      updatedAtMs: 3,
      attempts: 0,
      lastError: null,
    },
    {
      id: 'de1',
      ownerId: UID,
      collection: 'entries',
      recordId: 'ent_del',
      operation: 'delete',
      payload: {},
      createdAtMs: 4,
      updatedAtMs: 4,
      attempts: 0,
      lastError: null,
    },
  ];

  const ordered = sortPendingItemsForUpload(items).map((i) => i.id);
  assert.deepEqual(ordered, ['c1', 'e1', 'de1', 'd1']);
});

test('overlayPendingOnRecords preserves offline edits/creates/deletes on top of cloud sync', () => {
  const cloud: Customer[] = [
    { id: 'c1', ownerId: UID, name: 'Old Name', phone: '0300', cnic: '', address: '', notes: '', isInactive: false },
    { id: 'c2', ownerId: UID, name: 'To Delete', phone: '0301', cnic: '', address: '', notes: '', isInactive: false },
    { id: 'c3', ownerId: UID, name: 'Existing Cloud', phone: '0302', cnic: '', address: '', notes: '', isInactive: false },
  ];
  const pending: PendingSyncItem[] = [
    {
      id: buildPendingItemId(UID, 'customers', 'c1'),
      ownerId: UID,
      collection: 'customers',
      recordId: 'c1',
      operation: 'update',
      payload: { name: 'Offline Edited', phone: '0300', cnic: '', address: '', notes: '', isInactive: false },
      createdAtMs: 1,
      updatedAtMs: 1,
      attempts: 0,
      lastError: null,
    },
    {
      id: buildPendingItemId(UID, 'customers', 'c2'),
      ownerId: UID,
      collection: 'customers',
      recordId: 'c2',
      operation: 'delete',
      payload: {},
      createdAtMs: 2,
      updatedAtMs: 2,
      attempts: 0,
      lastError: null,
    },
    {
      id: buildPendingItemId(UID, 'customers', 'c4'),
      ownerId: UID,
      collection: 'customers',
      recordId: 'c4',
      operation: 'create',
      payload: { name: 'New Offline Customer', phone: '0304', cnic: '', address: '', notes: '', isInactive: false },
      createdAtMs: 3,
      updatedAtMs: 3,
      attempts: 0,
      lastError: null,
    },
  ];

  const merged = overlayPendingOnRecords(cloud, pending, 'customers', (id, data, ownerId) => ({
    id,
    ownerId,
    name: String(data.name || ''),
    phone: String(data.phone || ''),
    cnic: String(data.cnic || ''),
    address: String(data.address || ''),
    notes: String(data.notes || ''),
    isInactive: Boolean(data.isInactive),
  }));

  const byId = new Map(merged.map((c) => [c.id, c]));
  assert.equal(byId.size, 3);
  assert.equal(byId.get('c1')?.name, 'Offline Edited');
  assert.equal(byId.has('c2'), false);
  assert.equal(byId.get('c3')?.name, 'Existing Cloud');
  assert.equal(byId.get('c4')?.name, 'New Offline Customer');
});

test('shouldReplaceLocalWithCloud NEVER wipes valid local customers with empty/cache snapshot', () => {
  // Offline cache returns empty while local IndexedDB has 5 customers -> MUST NOT wipe!
  assert.equal(
    shouldReplaceLocalWithCloud({ wasFull: true, anyFromCache: true, cloudCount: 0, localCount: 5 }),
    false
  );
  // Server returns 0 while local has 5 -> refuse silent wipe!
  assert.equal(
    shouldReplaceLocalWithCloud({ wasFull: true, anyFromCache: false, cloudCount: 0, localCount: 5 }),
    false
  );
  // Cache snapshot with partial results -> merge instead of replace!
  assert.equal(
    shouldReplaceLocalWithCloud({ wasFull: true, anyFromCache: true, cloudCount: 2, localCount: 5 }),
    false
  );
  // Authoritative non-empty server snapshot during full resync -> safe to replace!
  assert.equal(
    shouldReplaceLocalWithCloud({ wasFull: true, anyFromCache: false, cloudCount: 5, localCount: 5 }),
    true
  );
  // Delta sync -> never replace whole list!
  assert.equal(
    shouldReplaceLocalWithCloud({ wasFull: false, anyFromCache: false, cloudCount: 1, localCount: 5 }),
    false
  );
});

test('computeSyncPhase & labels report all 5 accurate states without false Synced claim', () => {
  assert.equal(
    computeSyncPhase({ isOnline: false, isCloudMode: true, isSyncing: false, hasPendingWrites: false, pendingCount: 0, syncError: null, hasConfirmedCloudSync: true }),
    'offline'
  );
  assert.equal(
    computeSyncPhase({ isOnline: true, isCloudMode: true, isSyncing: true, hasPendingWrites: true, pendingCount: 2, syncError: null, hasConfirmedCloudSync: false }),
    'syncing'
  );
  assert.equal(
    computeSyncPhase({ isOnline: true, isCloudMode: true, isSyncing: false, hasPendingWrites: false, pendingCount: 1, syncError: 'Network error', hasConfirmedCloudSync: false }),
    'error'
  );
  assert.equal(
    computeSyncPhase({ isOnline: true, isCloudMode: true, isSyncing: false, hasPendingWrites: false, pendingCount: 2, syncError: null, hasConfirmedCloudSync: true }),
    'pending'
  );
  // Not confirmed yet -> must stay 'pending', never 'synced'
  assert.equal(
    computeSyncPhase({ isOnline: true, isCloudMode: true, isSyncing: false, hasPendingWrites: false, pendingCount: 0, syncError: null, hasConfirmedCloudSync: false }),
    'pending'
  );
  assert.equal(
    computeSyncPhase({ isOnline: true, isCloudMode: true, isSyncing: false, hasPendingWrites: false, pendingCount: 0, syncError: null, hasConfirmedCloudSync: true }),
    'synced'
  );
  assert.match(getSyncPhaseLabel('synced'), /Confirmed by Firestore/i);
  assert.match(getSyncPhaseLabel('offline'), /Saved locally/i);
  assert.match(getSyncPhaseLabel('pending'), /Waiting for internet/i);
  assert.match(getSyncPhaseLabel('syncing'), /Uploading or downloading/i);
  assert.match(getSyncPhaseLabel('error'), /local copy preserved/i);
});
