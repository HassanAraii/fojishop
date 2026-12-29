import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTHORIZED_OWNER_EMAIL,
  canUnlockOfflineWithPin,
  canUseOfflineSession,
  classifyAuthError,
  computeNextLockoutDurationMs,
  createOrUpdateOnlineOfflineProfile,
  createPinVerifier,
  formatLockoutRemaining,
  isAuthorizedOwnerEmail,
  isRecordOwnedBy,
  isValidPinFormat,
  PIN_PBKDF2_ITERATIONS,
  verifyPinWithLockout,
  type AuthorizedOfflineProfile,
} from './offlineAuth';

function makeProfile(overrides: Partial<AuthorizedOfflineProfile> = {}): AuthorizedOfflineProfile {
  return {
    uid: 'uid_owner_1',
    email: AUTHORIZED_OWNER_EMAIL,
    displayName: 'Shop Owner',
    emailVerified: true,
    lastOnlineAuthAt: '2026-12-26T00:00:00.000Z',
    loggedOutAt: null,
    pinEnabled: false,
    pinSaltBase64: null,
    pinHashBase64: null,
    pinIterations: PIN_PBKDF2_ITERATIONS,
    failedPinAttempts: 0,
    lockoutUntilMs: 0,
    ...overrides,
  };
}

test('isValidPinFormat accepts strictly 4 ASCII digits', () => {
  assert.equal(isValidPinFormat('0000'), true);
  assert.equal(isValidPinFormat('4829'), true);
  assert.equal(isValidPinFormat('123'), false);
  assert.equal(isValidPinFormat('12345'), false);
  assert.equal(isValidPinFormat('12a4'), false);
  assert.equal(isValidPinFormat(''), false);
});

test('createPinVerifier uses unique random salt and never stores plain PIN', async () => {
  const v1 = await createPinVerifier('2580', 10000);
  const v2 = await createPinVerifier('2580', 10000);
  assert.notEqual(v1.saltBase64, v2.saltBase64);
  assert.notEqual(v1.hashBase64, v2.hashBase64);
  assert.ok(!v1.hashBase64.includes('2580'));
  assert.ok(!v1.saltBase64.includes('2580'));
});

test('verifyPinWithLockout accepts correct PIN and rejects wrong PIN', async () => {
  const verifier = await createPinVerifier('7410', 10000);
  const profile = makeProfile({
    pinEnabled: true,
    pinSaltBase64: verifier.saltBase64,
    pinHashBase64: verifier.hashBase64,
    pinIterations: verifier.iterations,
  });

  const bad = await verifyPinWithLockout('0000', profile, 1_000_000);
  assert.equal(bad.ok, false);
  assert.equal(bad.nextProfile.failedPinAttempts, 1);
  assert.equal(bad.lockoutRemainingMs, 0);

  const good = await verifyPinWithLockout('7410', bad.nextProfile, 1_001_000);
  assert.equal(good.ok, true);
  assert.equal(good.nextProfile.failedPinAttempts, 0);
  assert.equal(good.nextProfile.lockoutUntilMs, 0);
});

test('escalating lockout triggers at 5th fail, caps at 5 min, and unlocks after waiting', async () => {
  assert.equal(computeNextLockoutDurationMs(4), 0);
  assert.equal(computeNextLockoutDurationMs(5), 30_000);
  assert.equal(computeNextLockoutDurationMs(6), 60_000);
  assert.equal(computeNextLockoutDurationMs(7), 120_000);
  assert.equal(computeNextLockoutDurationMs(8), 300_000);
  assert.equal(computeNextLockoutDurationMs(20), 300_000);

  const verifier = await createPinVerifier('1357', 10000);
  let profile = makeProfile({
    pinEnabled: true,
    pinSaltBase64: verifier.saltBase64,
    pinHashBase64: verifier.hashBase64,
    pinIterations: verifier.iterations,
  });

  const baseNow = 10_000_000;
  for (let i = 1; i <= 4; i += 1) {
    const r = await verifyPinWithLockout('9999', profile, baseNow + i * 100);
    assert.equal(r.ok, false);
    assert.equal(r.lockoutRemainingMs, 0);
    profile = r.nextProfile;
  }

  // 5th wrong attempt triggers 30s lockout
  const fifth = await verifyPinWithLockout('9999', profile, baseNow + 500);
  assert.equal(fifth.ok, false);
  assert.equal(fifth.lockoutRemainingMs, 30_000);
  profile = fifth.nextProfile;

  // Even correct PIN is paused during active lockout
  const duringLockout = await verifyPinWithLockout('1357', profile, baseNow + 10_000);
  assert.equal(duringLockout.ok, false);
  assert.ok(duringLockout.lockoutRemainingMs > 0);
  assert.equal(formatLockoutRemaining(duringLockout.lockoutRemainingMs), '21s');

  // After lockout expires, correct PIN succeeds cleanly (not permanent lockout!)
  const afterLockout = await verifyPinWithLockout('1357', profile, baseNow + 31_000);
  assert.equal(afterLockout.ok, true);
  assert.equal(afterLockout.nextProfile.failedPinAttempts, 0);
  assert.equal(afterLockout.nextProfile.lockoutUntilMs, 0);
});

test('canUseOfflineSession only allows verified non-logged-out accounts', () => {
  assert.equal(canUseOfflineSession(makeProfile()), true);
  assert.equal(canUseOfflineSession(null), false);
  assert.equal(canUseOfflineSession(undefined), false);
  assert.equal(canUseOfflineSession(makeProfile({ loggedOutAt: '2026-12-26T01:00:00.000Z' })), false);
  assert.equal(canUseOfflineSession(makeProfile({ emailVerified: false })), false);
  assert.equal(canUseOfflineSession(makeProfile({ uid: '' })), false);
});

test('canUnlockOfflineWithPin allows signed-out verified account only when valid PIN is set', async () => {
  const verifier = await createPinVerifier('1234', 10000);
  const signedOutWithPin = makeProfile({
    loggedOutAt: '2026-12-26T01:00:00.000Z',
    pinEnabled: true,
    pinSaltBase64: verifier.saltBase64,
    pinHashBase64: verifier.hashBase64,
    pinIterations: verifier.iterations,
  });

  assert.equal(canUseOfflineSession(signedOutWithPin), false);
  assert.equal(canUnlockOfflineWithPin(signedOutWithPin), true);

  // Must remain false without valid PIN, salt/hash, verified email, or uid
  assert.equal(canUnlockOfflineWithPin(null), false);
  assert.equal(canUnlockOfflineWithPin(undefined), false);
  assert.equal(canUnlockOfflineWithPin(makeProfile({ pinEnabled: false })), false);
  assert.equal(canUnlockOfflineWithPin(makeProfile({ pinEnabled: true, pinHashBase64: null })), false);
  assert.equal(canUnlockOfflineWithPin(makeProfile({ pinEnabled: true, pinSaltBase64: null })), false);
  assert.equal(
    canUnlockOfflineWithPin({ ...signedOutWithPin, emailVerified: false }),
    false
  );
  assert.equal(
    canUnlockOfflineWithPin({ ...signedOutWithPin, uid: '' }),
    false
  );
  // Any other email must be blocked even with valid PIN & verified email
  assert.equal(
    canUnlockOfflineWithPin({ ...signedOutWithPin, email: 'other@gmail.com' }),
    false
  );
});

test('single-owner restriction allows only verified rawahroohe43@gmail.com (case-insensitive)', () => {
  assert.equal(isAuthorizedOwnerEmail('rawahroohe43@gmail.com'), true);
  assert.equal(isAuthorizedOwnerEmail('  RawahRoohe43@Gmail.COM  '), true);
  assert.equal(isAuthorizedOwnerEmail('hassanhanif227@gmail.com'), false);
  assert.equal(isAuthorizedOwnerEmail('attacker@gmail.com'), false);
  assert.equal(isAuthorizedOwnerEmail(''), false);
  assert.equal(isAuthorizedOwnerEmail(null), false);
  assert.equal(canUseOfflineSession(makeProfile({ email: 'other@gmail.com' })), false);
  assert.equal(canUseOfflineSession(makeProfile({ email: 'rawahroohe43@gmail.com' })), true);
});

test('isRecordOwnedBy enforces strict per-account isolation', () => {
  assert.equal(isRecordOwnedBy('uid_A', 'uid_A'), true);
  assert.equal(isRecordOwnedBy('uid_A', 'uid_B'), false);
  assert.equal(isRecordOwnedBy(undefined, 'uid_A'), false);
  assert.equal(isRecordOwnedBy('uid_A', ''), false);
});

test('createOrUpdateOnlineOfflineProfile keeps PIN verifier but clears lockout on online Google auth', async () => {
  const verifier = await createPinVerifier('6543', 10000);
  const locked = makeProfile({
    loggedOutAt: '2026-12-26T01:00:00.000Z',
    pinEnabled: true,
    pinSaltBase64: verifier.saltBase64,
    pinHashBase64: verifier.hashBase64,
    pinIterations: verifier.iterations,
    failedPinAttempts: 6,
    lockoutUntilMs: Date.now() + 60_000,
  });

  const refreshed = createOrUpdateOnlineOfflineProfile(locked, {
    uid: locked.uid,
    email: locked.email,
    displayName: 'Updated Owner',
    emailVerified: true,
  });

  assert.equal(refreshed.loggedOutAt, null);
  assert.equal(refreshed.pinEnabled, true);
  assert.equal(refreshed.pinHashBase64, verifier.hashBase64);
  assert.equal(refreshed.failedPinAttempts, 0);
  assert.equal(refreshed.lockoutUntilMs, 0);
  assert.equal(canUseOfflineSession(refreshed), true);
});

test('classifyAuthError distinguishes expired/revoked tokens from cancelled popup', () => {
  const expired = classifyAuthError({ code: 'auth/user-token-expired' });
  assert.equal(expired.requiresReauth, true);
  assert.equal(expired.cancelled, false);

  const revoked = classifyAuthError({ code: 'auth/id-token-revoked' });
  assert.equal(revoked.requiresReauth, true);

  const permDenied = classifyAuthError(new Error('Missing or insufficient permissions.'));
  assert.equal(permDenied.requiresReauth, true);

  const closed = classifyAuthError({ code: 'auth/popup-closed-by-user' });
  assert.equal(closed.cancelled, true);
  assert.equal(closed.requiresReauth, false);
});

test('offline password record uses unique salt, rejects short/wrong passwords, and enforces temporary lockout', async () => {
  const {
    createOfflinePasswordRecord,
    isValidOfflinePassword,
    verifyOfflinePasswordWithLockout,
  } = await import('./offlineAuth');

  assert.ok(isValidOfflinePassword('123') !== null);
  assert.equal(isValidOfflinePassword('shop123'), null);

  const r1 = await createOfflinePasswordRecord('MyShop@1', 10000);
  const r2 = await createOfflinePasswordRecord('MyShop@1', 10000);
  assert.notEqual(r1.saltBase64, r2.saltBase64);
  assert.notEqual(r1.hashBase64, r2.hashBase64);
  assert.ok(!r1.hashBase64.includes('MyShop@1'));

  let rec = r1;
  const t0 = 5_000_000;
  for (let i = 1; i <= 4; i += 1) {
    const res = await verifyOfflinePasswordWithLockout('wrong', rec, t0 + i * 100);
    assert.equal(res.ok, false);
    assert.equal(res.lockoutRemainingMs, 0);
    rec = res.nextRecord;
  }
  const fifth = await verifyOfflinePasswordWithLockout('wrong', rec, t0 + 500);
  assert.equal(fifth.ok, false);
  assert.equal(fifth.lockoutRemainingMs, 30_000);
  rec = fifth.nextRecord;

  const blocked = await verifyOfflinePasswordWithLockout('MyShop@1', rec, t0 + 10_000);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.lockoutRemainingMs > 0);

  const okAfterWait = await verifyOfflinePasswordWithLockout('MyShop@1', rec, t0 + 31_000);
  assert.equal(okAfterWait.ok, true);
  assert.equal(okAfterWait.nextRecord.failedAttempts, 0);
});
