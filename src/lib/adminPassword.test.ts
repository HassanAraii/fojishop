import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_PASSWORD_MIN_LENGTH,
  createAdminPasswordRecord,
  validateAdminPasswordSetup,
  verifyAdminPassword,
} from './adminPassword';

test('validateAdminPasswordSetup enforces min length and matching confirmation', () => {
  assert.ok(validateAdminPasswordSetup('123', '123') !== null);
  assert.equal(ADMIN_PASSWORD_MIN_LENGTH, 4);
  assert.equal(validateAdminPasswordSetup('1234', '1234'), null);
  assert.ok(validateAdminPasswordSetup('Shop@123', 'Shop@999') !== null);
  assert.equal(validateAdminPasswordSetup('Shop@123', 'Shop@123'), null);
});

test('createAdminPasswordRecord stores unique salted PBKDF2 hash and never plaintext', async () => {
  const r1 = await createAdminPasswordRecord('RoohShop#2026', 10000);
  const r2 = await createAdminPasswordRecord('RoohShop#2026', 10000);
  assert.notEqual(r1.saltBase64, r2.saltBase64);
  assert.notEqual(r1.hashBase64, r2.hashBase64);
  assert.ok(!r1.hashBase64.includes('RoohShop'));
  assert.ok(!r1.saltBase64.includes('RoohShop'));
  assert.equal(r1.failedAttempts, 0);
  assert.equal(r1.lockoutUntilMs, 0);
});

test('verifyAdminPassword rejects wrong passwords, accepts correct password, and enforces temporary lockout', async () => {
  let rec = await createAdminPasswordRecord('MyAdmin@99', 10000);
  const t0 = 5_000_000;

  for (let i = 1; i <= 4; i += 1) {
    const res = await verifyAdminPassword('wrong-pass', rec, t0 + i * 100);
    assert.equal(res.ok, false);
    assert.equal(res.lockoutRemainingMs, 0);
    rec = res.nextRecord;
  }

  // 5th failed attempt triggers temporary 30s lockout
  const fifth = await verifyAdminPassword('wrong-pass', rec, t0 + 500);
  assert.equal(fifth.ok, false);
  assert.equal(fifth.lockoutRemainingMs, 30_000);
  rec = fifth.nextRecord;

  // Even correct password is paused during lockout window
  const paused = await verifyAdminPassword('MyAdmin@99', rec, t0 + 5_000);
  assert.equal(paused.ok, false);
  assert.ok(paused.lockoutRemainingMs > 0);

  // After lockout ends, correct password succeeds and resets counters
  const ok = await verifyAdminPassword('MyAdmin@99', rec, t0 + 31_000);
  assert.equal(ok.ok, true);
  assert.equal(ok.nextRecord.failedAttempts, 0);
  assert.equal(ok.nextRecord.lockoutUntilMs, 0);
});
