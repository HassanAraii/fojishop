import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateUpdateSafety } from './pwaUpdateSafety';

test('evaluateUpdateSafety blocks refresh while modal, backup, or active sync is running', () => {
  assert.equal(
    evaluateUpdateSafety({
      isModalOpen: true,
      isBackingUp: false,
      isSyncing: false,
      hasPendingWrites: false,
      pendingLocalCount: 0,
    }).canRefreshNow,
    false
  );
  assert.equal(
    evaluateUpdateSafety({
      isModalOpen: false,
      isBackingUp: true,
      isSyncing: false,
      hasPendingWrites: false,
      pendingLocalCount: 0,
    }).canRefreshNow,
    false
  );
  assert.equal(
    evaluateUpdateSafety({
      isModalOpen: false,
      isBackingUp: false,
      isSyncing: true,
      hasPendingWrites: false,
      pendingLocalCount: 0,
    }).canRefreshNow,
    false
  );
  assert.equal(
    evaluateUpdateSafety({
      isModalOpen: false,
      isBackingUp: false,
      isSyncing: false,
      hasPendingWrites: true,
      pendingLocalCount: 0,
    }).canRefreshNow,
    false
  );
});

test('evaluateUpdateSafety allows safe refresh when idle and reassures pending offline records', () => {
  const withPending = evaluateUpdateSafety({
    isModalOpen: false,
    isBackingUp: false,
    isSyncing: false,
    hasPendingWrites: false,
    pendingLocalCount: 3,
  });
  assert.equal(withPending.canRefreshNow, true);
  assert.ok(withPending.message.toLowerCase().includes('pending offline'));

  const clean = evaluateUpdateSafety({
    isModalOpen: false,
    isBackingUp: false,
    isSyncing: false,
    hasPendingWrites: false,
    pendingLocalCount: 0,
  });
  assert.equal(clean.canRefreshNow, true);
  assert.ok(clean.message.toLowerCase().includes('without clearing'));
});
