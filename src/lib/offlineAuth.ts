import { idbDeleteAuthMeta, idbGetAuthMeta, idbListAuthMeta, idbSetAuthMeta } from './indexedDbStore';

export const PIN_PBKDF2_ITERATIONS = 120000;
export const PIN_SALT_BYTES = 16;
export const PIN_HASH_BITS = 256;
export const PIN_MAX_FREE_ATTEMPTS = 4; // 5th wrong attempt triggers 30s lockout

export const AUTHORIZED_OWNER_EMAIL = 'rawahroohe43@gmail.com';
export const UNAUTHORIZED_OWNER_MESSAGE =
  'Access restricted. This application is authorised for its registered shop owner only.';

export function isAuthorizedOwnerEmail(email: string | null | undefined): boolean {
  if (typeof email !== 'string') return false;
  return email.trim().toLowerCase() === AUTHORIZED_OWNER_EMAIL;
}

export interface AuthorizedOfflineProfile {
  uid: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  lastOnlineAuthAt: string;
  loggedOutAt: string | null;
  pinEnabled: boolean;
  pinSaltBase64: string | null;
  pinHashBase64: string | null;
  pinIterations: number;
  failedPinAttempts: number;
  lockoutUntilMs: number;
}

export interface PinVerifyResult {
  ok: boolean;
  error: string | null;
  lockoutRemainingMs: number;
  nextProfile: AuthorizedOfflineProfile;
}

export interface AuthErrorClassification {
  message: string;
  requiresReauth: boolean;
  cancelled: boolean;
}

const LAST_ACTIVE_UID_KEY = 'last_active_uid';
const PROFILE_PREFIX = 'offline_profile:';

function getWebCrypto(): Crypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
    return globalThis.crypto;
  }
  throw new Error(
    'Secure encryption (Web Crypto) is not available here. Open this app over HTTPS in a modern browser (like Chrome or Safari) to set your offline PIN.'
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Validates that a PIN is strictly 4 ASCII digits (0000-9999).
 */
export function isValidPinFormat(pin: string): boolean {
  return /^\d{4}$/.test(pin);
}

/**
 * Derives a PBKDF2-SHA256 hash of a 4-digit PIN using a per-PIN random salt.
 * Never stores or returns the plain-text PIN.
 */
export async function derivePinHashBase64(
  pin: string,
  saltBase64: string,
  iterations: number = PIN_PBKDF2_ITERATIONS
): Promise<string> {
  if (!isValidPinFormat(pin)) {
    throw new Error('PIN must be exactly 4 digits.');
  }
  const cryptoObj = getWebCrypto();
  const encoder = new TextEncoder();
  const keyMaterial = await cryptoObj.subtle.importKey(
    'raw',
    encoder.encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const saltBytes = base64ToBytes(saltBase64);
  const derivedBits = await cryptoObj.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    PIN_HASH_BITS
  );
  return bytesToBase64(new Uint8Array(derivedBits));
}

export async function createPinVerifier(
  pin: string,
  iterations: number = PIN_PBKDF2_ITERATIONS
): Promise<{ saltBase64: string; hashBase64: string; iterations: number }> {
  if (!isValidPinFormat(pin)) {
    throw new Error('PIN must be exactly 4 digits.');
  }
  const cryptoObj = getWebCrypto();
  const salt = new Uint8Array(PIN_SALT_BYTES);
  cryptoObj.getRandomValues(salt);
  const saltBase64 = bytesToBase64(salt);
  const hashBase64 = await derivePinHashBase64(pin, saltBase64, iterations);
  return { saltBase64, hashBase64, iterations };
}

/**
 * Escalating temporary lockout duration (in milliseconds).
 * Never locks a user out permanently — capped at 5 minutes and always bypassable
 * by signing in with Google online.
 */
export function computeNextLockoutDurationMs(failedAttempts: number): number {
  if (failedAttempts <= PIN_MAX_FREE_ATTEMPTS) return 0;
  if (failedAttempts === 5) return 30 * 1000;
  if (failedAttempts === 6) return 60 * 1000;
  if (failedAttempts === 7) return 120 * 1000;
  return 5 * 60 * 1000;
}

export function getLockoutRemainingMs(
  profile: Pick<AuthorizedOfflineProfile, 'lockoutUntilMs'>,
  nowMs: number = Date.now()
): number {
  if (!profile.lockoutUntilMs || profile.lockoutUntilMs <= nowMs) return 0;
  return profile.lockoutUntilMs - nowMs;
}

export function formatLockoutRemaining(ms: number): string {
  const totalSeconds = Math.max(1, Math.ceil(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

/**
 * Verifies a 4-digit PIN in constant time and updates failed-attempt / lockout counters.
 */
export async function verifyPinWithLockout(
  pin: string,
  profile: AuthorizedOfflineProfile,
  nowMs: number = Date.now()
): Promise<PinVerifyResult> {
  if (!profile.pinEnabled || !profile.pinSaltBase64 || !profile.pinHashBase64) {
    return {
      ok: true,
      error: null,
      lockoutRemainingMs: 0,
      nextProfile: { ...profile, failedPinAttempts: 0, lockoutUntilMs: 0 },
    };
  }

  const remaining = getLockoutRemainingMs(profile, nowMs);
  if (remaining > 0) {
    return {
      ok: false,
      error: `Too many wrong attempts. Try again in ${formatLockoutRemaining(remaining)}, or sign in with Google online.`,
      lockoutRemainingMs: remaining,
      nextProfile: profile,
    };
  }

  if (!isValidPinFormat(pin)) {
    return {
      ok: false,
      error: 'Enter a 4-digit numeric PIN.',
      lockoutRemainingMs: 0,
      nextProfile: profile,
    };
  }

  const derivedBase64 = await derivePinHashBase64(
    pin,
    profile.pinSaltBase64,
    profile.pinIterations || PIN_PBKDF2_ITERATIONS
  );
  const isMatch = constantTimeEqual(
    base64ToBytes(derivedBase64),
    base64ToBytes(profile.pinHashBase64)
  );

  if (isMatch) {
    return {
      ok: true,
      error: null,
      lockoutRemainingMs: 0,
      nextProfile: {
        ...profile,
        failedPinAttempts: 0,
        lockoutUntilMs: 0,
      },
    };
  }

  const nextAttempts = (profile.failedPinAttempts || 0) + 1;
  const lockoutDurationMs = computeNextLockoutDurationMs(nextAttempts);
  const nextProfile: AuthorizedOfflineProfile = {
    ...profile,
    failedPinAttempts: nextAttempts,
    lockoutUntilMs: lockoutDurationMs > 0 ? nowMs + lockoutDurationMs : 0,
  };

  if (lockoutDurationMs > 0) {
    return {
      ok: false,
      error: `Wrong PIN (${nextAttempts} attempts). Locked for ${formatLockoutRemaining(lockoutDurationMs)}. You can also sign in with Google online to unlock.`,
      lockoutRemainingMs: lockoutDurationMs,
      nextProfile,
    };
  }

  const left = Math.max(0, PIN_MAX_FREE_ATTEMPTS + 1 - nextAttempts);
  return {
    ok: false,
    error: `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left before a short wait.`,
    lockoutRemainingMs: 0,
    nextProfile,
  };
}

/**
 * Pure eligibility rule for offline access:
 * ONLY the authorized, previously verified shop owner Google account that has NOT
 * explicitly logged out on this device may reopen its own local khata offline.
 */
export function canUseOfflineSession(
  profile: AuthorizedOfflineProfile | null | undefined
): profile is AuthorizedOfflineProfile {
  if (!profile) return false;
  if (!profile.uid || !profile.email) return false;
  if (profile.emailVerified !== true) return false;
  if (!isAuthorizedOwnerEmail(profile.email)) return false;
  if (profile.loggedOutAt !== null) return false;
  return true;
}

/**
 * Allows the authorized, previously verified shop owner Google account to reopen its
 * saved local khata offline even after signing out ONLY when a salted 4-digit PIN
 * verifier is enabled on this device.
 */
export function canUnlockOfflineWithPin(
  profile: AuthorizedOfflineProfile | null | undefined
): profile is AuthorizedOfflineProfile {
  if (!profile) return false;
  if (!profile.uid || !profile.email) return false;
  if (profile.emailVerified !== true) return false;
  if (!isAuthorizedOwnerEmail(profile.email)) return false;
  if (!profile.pinEnabled || !profile.pinSaltBase64 || !profile.pinHashBase64) return false;
  return true;
}

/**
 * Ensures account isolation: a target record ownerId must strictly match the active uid.
 */
export function isRecordOwnedBy(recordOwnerId: string | undefined, activeUid: string): boolean {
  if (!activeUid) return false;
  return recordOwnerId === activeUid;
}

/**
 * Maps Firebase Auth / Firestore auth-related errors to clear user-facing copy
 * and flags expired/revoked sessions that require fresh online Google sign-in.
 */
export function classifyAuthError(error: unknown): AuthErrorClassification {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const msg = error instanceof Error ? error.message : String(error || '');
  const lower = `${code} ${msg}`.toLowerCase();

  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request'
  ) {
    return {
      message: 'Sign-in was cancelled before finishing.',
      requiresReauth: false,
      cancelled: true,
    };
  }
  if (code === 'auth/popup-blocked') {
    return {
      message: 'Sign-in popup was blocked by the browser. Allow popups for this site and try again.',
      requiresReauth: false,
      cancelled: false,
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      message: 'No internet connection. Connect online to sign in with Google.',
      requiresReauth: false,
      cancelled: false,
    };
  }
  if (
    code === 'auth/user-token-expired' ||
    code === 'auth/id-token-revoked' ||
    code === 'auth/requires-recent-login' ||
    code === 'auth/invalid-user-token'
  ) {
    return {
      message: 'Your Google session expired or was revoked. Connect to the internet and sign in again. Your local records are still safe.',
      requiresReauth: true,
      cancelled: false,
    };
  }
  if (code === 'auth/user-disabled') {
    return {
      message: 'This Google account has been disabled for this app. Contact the project administrator.',
      requiresReauth: true,
      cancelled: false,
    };
  }
  if (code === 'auth/unauthorized-domain') {
    return {
      message: 'This web address is not yet added to Firebase Authorized Domains.',
      requiresReauth: false,
      cancelled: false,
    };
  }
  if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return {
      message: 'Access to cloud records was denied. Please sign in again with your verified Google account. Local records remain safe.',
      requiresReauth: true,
      cancelled: false,
    };
  }
  return {
    message: 'Could not sign in with Google right now. Check your internet connection and try again.',
    requiresReauth: false,
    cancelled: false,
  };
}

// --- IndexedDB persistence helpers for authorized offline profiles ---

export async function loadOfflineProfile(uid: string): Promise<AuthorizedOfflineProfile | null> {
  if (!uid) return null;
  const val = await idbGetAuthMeta<AuthorizedOfflineProfile>(`${PROFILE_PREFIX}${uid}`);
  if (!val || typeof val !== 'object' || val.uid !== uid) return null;
  return val;
}

export async function saveOfflineProfile(profile: AuthorizedOfflineProfile): Promise<boolean> {
  if (!profile.uid) return false;
  return idbSetAuthMeta(`${PROFILE_PREFIX}${profile.uid}`, profile);
}

export async function getLastActiveOfflineUid(): Promise<string | null> {
  const val = await idbGetAuthMeta<string>(LAST_ACTIVE_UID_KEY);
  return typeof val === 'string' && val.length > 0 ? val : null;
}

export async function setLastActiveOfflineUid(uid: string): Promise<boolean> {
  if (!uid) return false;
  return idbSetAuthMeta(LAST_ACTIVE_UID_KEY, uid);
}

export async function clearLastActiveOfflineUid(): Promise<void> {
  await idbDeleteAuthMeta(LAST_ACTIVE_UID_KEY);
}

export async function loadAllAuthorizedOfflineProfiles(): Promise<AuthorizedOfflineProfile[]> {
  const rows = await idbListAuthMeta<AuthorizedOfflineProfile>(PROFILE_PREFIX);
  return rows
    .filter((p) => p && typeof p === 'object' && typeof p.uid === 'string')
    .sort((a, b) => (b.lastOnlineAuthAt || '').localeCompare(a.lastOnlineAuthAt || ''));
}

export function createOrUpdateOnlineOfflineProfile(
  existing: AuthorizedOfflineProfile | null,
  userInfo: { uid: string; email: string; displayName: string; emailVerified: boolean }
): AuthorizedOfflineProfile {
  return {
    uid: userInfo.uid,
    email: userInfo.email,
    displayName: userInfo.displayName,
    emailVerified: userInfo.emailVerified,
    lastOnlineAuthAt: new Date().toISOString(),
    loggedOutAt: null,
    pinEnabled: existing?.pinEnabled ?? false,
    pinSaltBase64: existing?.pinSaltBase64 ?? null,
    pinHashBase64: existing?.pinHashBase64 ?? null,
    pinIterations: existing?.pinIterations ?? PIN_PBKDF2_ITERATIONS,
    // Fresh online Google sign-in safely clears any temporary PIN lockout
    failedPinAttempts: 0,
    lockoutUntilMs: 0,
  };
}

// --- Password-protected standalone local offline workspace ---

export const LOCAL_OFFLINE_WORKSPACE_UID = 'offline_local';
export const OFFLINE_PASSWORD_MIN_LENGTH = 4;
export const OFFLINE_PASSWORD_MAX_LENGTH = 64;
const OFFLINE_PASSWORD_KEY = 'local_offline_password_v1';

export interface LocalOfflinePasswordRecord {
  saltBase64: string;
  hashBase64: string;
  iterations: number;
  createdAt: string;
  updatedAt: string;
  failedAttempts: number;
  lockoutUntilMs: number;
}

export interface OfflinePasswordVerifyResult {
  ok: boolean;
  error: string | null;
  lockoutRemainingMs: number;
  nextRecord: LocalOfflinePasswordRecord;
}

export function isValidOfflinePassword(password: string): string | null {
  if (typeof password !== 'string') return 'Enter a password.';
  if (password.length < OFFLINE_PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${OFFLINE_PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > OFFLINE_PASSWORD_MAX_LENGTH) {
    return `Password must be ${OFFLINE_PASSWORD_MAX_LENGTH} characters or less.`;
  }
  return null;
}

export async function derivePasswordHashBase64(
  password: string,
  saltBase64: string,
  iterations: number = PIN_PBKDF2_ITERATIONS
): Promise<string> {
  const cryptoObj = getWebCrypto();
  const encoder = new TextEncoder();
  const keyMaterial = await cryptoObj.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const saltBytes = base64ToBytes(saltBase64);
  const derivedBits = await cryptoObj.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    PIN_HASH_BITS
  );
  return bytesToBase64(new Uint8Array(derivedBits));
}

export async function createOfflinePasswordRecord(
  password: string,
  iterations: number = PIN_PBKDF2_ITERATIONS
): Promise<LocalOfflinePasswordRecord> {
  const validationError = isValidOfflinePassword(password);
  if (validationError) throw new Error(validationError);
  const cryptoObj = getWebCrypto();
  const salt = new Uint8Array(PIN_SALT_BYTES);
  cryptoObj.getRandomValues(salt);
  const saltBase64 = bytesToBase64(salt);
  const hashBase64 = await derivePasswordHashBase64(password, saltBase64, iterations);
  const now = new Date().toISOString();
  return {
    saltBase64,
    hashBase64,
    iterations,
    createdAt: now,
    updatedAt: now,
    failedAttempts: 0,
    lockoutUntilMs: 0,
  };
}

export async function verifyOfflinePasswordWithLockout(
  password: string,
  record: LocalOfflinePasswordRecord,
  nowMs: number = Date.now()
): Promise<OfflinePasswordVerifyResult> {
  const remaining = getLockoutRemainingMs(record, nowMs);
  if (remaining > 0) {
    return {
      ok: false,
      error: `Too many wrong passwords. Try again in ${formatLockoutRemaining(remaining)}.`,
      lockoutRemainingMs: remaining,
      nextRecord: record,
    };
  }

  if (!password) {
    return {
      ok: false,
      error: 'Enter your offline password.',
      lockoutRemainingMs: 0,
      nextRecord: record,
    };
  }

  const derivedBase64 = await derivePasswordHashBase64(
    password,
    record.saltBase64,
    record.iterations || PIN_PBKDF2_ITERATIONS
  );
  const isMatch = constantTimeEqual(
    base64ToBytes(derivedBase64),
    base64ToBytes(record.hashBase64)
  );

  if (isMatch) {
    return {
      ok: true,
      error: null,
      lockoutRemainingMs: 0,
      nextRecord: {
        ...record,
        failedAttempts: 0,
        lockoutUntilMs: 0,
      },
    };
  }

  const nextAttempts = (record.failedAttempts || 0) + 1;
  const lockoutDurationMs = computeNextLockoutDurationMs(nextAttempts);
  const nextRecord: LocalOfflinePasswordRecord = {
    ...record,
    failedAttempts: nextAttempts,
    lockoutUntilMs: lockoutDurationMs > 0 ? nowMs + lockoutDurationMs : 0,
  };

  if (lockoutDurationMs > 0) {
    return {
      ok: false,
      error: `Wrong password (${nextAttempts} attempts). Wait ${formatLockoutRemaining(lockoutDurationMs)} before trying again.`,
      lockoutRemainingMs: lockoutDurationMs,
      nextRecord,
    };
  }

  const left = Math.max(0, PIN_MAX_FREE_ATTEMPTS + 1 - nextAttempts);
  return {
    ok: false,
    error: `Wrong password. ${left} ${left === 1 ? 'try' : 'tries'} left before a short wait.`,
    lockoutRemainingMs: 0,
    nextRecord,
  };
}

export async function loadOfflinePasswordRecord(): Promise<LocalOfflinePasswordRecord | null> {
  const val = await idbGetAuthMeta<LocalOfflinePasswordRecord>(OFFLINE_PASSWORD_KEY);
  if (!val || typeof val !== 'object' || !val.saltBase64 || !val.hashBase64) return null;
  return val;
}

export async function saveOfflinePasswordRecord(record: LocalOfflinePasswordRecord): Promise<void> {
  await idbSetAuthMeta(OFFLINE_PASSWORD_KEY, record);
}

