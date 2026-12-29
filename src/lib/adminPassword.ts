import {
  createOfflinePasswordRecord,
  formatLockoutRemaining,
  getLockoutRemainingMs,
  verifyOfflinePasswordWithLockout,
  type LocalOfflinePasswordRecord,
} from './offlineAuth';
import { idbGetAuthMeta, idbSetAuthMeta } from './indexedDbStore';

export const ADMIN_PASSWORD_KEY = 'admin_password_lock_v1';
export const ADMIN_SESSION_STORAGE_KEY = 'rooh_e_rawah_admin_unlocked_v1';
export const ADMIN_PASSWORD_MIN_LENGTH = 4;
export const ADMIN_PASSWORD_MAX_LENGTH = 64;

export type AdminPasswordRecord = LocalOfflinePasswordRecord;

export function validateAdminPassword(password: string): string | null {
  if (typeof password !== 'string') return 'Enter an Admin Password.';
  if (password.length < ADMIN_PASSWORD_MIN_LENGTH) {
    return `Admin Password must be at least ${ADMIN_PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > ADMIN_PASSWORD_MAX_LENGTH) {
    return `Admin Password must be ${ADMIN_PASSWORD_MAX_LENGTH} characters or less.`;
  }
  return null;
}

export function validateAdminPasswordSetup(
  password: string,
  confirmPassword: string
): string | null {
  const err = validateAdminPassword(password);
  if (err) return err;
  if (password !== confirmPassword) {
    return 'Both Admin Password fields must match.';
  }
  return null;
}

export async function createAdminPasswordRecord(
  password: string,
  iterations?: number
): Promise<AdminPasswordRecord> {
  const validationError = validateAdminPassword(password);
  if (validationError) throw new Error(validationError);
  return createOfflinePasswordRecord(password, iterations);
}

export async function verifyAdminPassword(
  password: string,
  record: AdminPasswordRecord,
  nowMs: number = Date.now()
) {
  return verifyOfflinePasswordWithLockout(password, record, nowMs);
}

export async function loadAdminPasswordRecord(): Promise<AdminPasswordRecord | null> {
  const val = await idbGetAuthMeta<AdminPasswordRecord>(ADMIN_PASSWORD_KEY);
  if (!val || typeof val !== 'object' || !val.saltBase64 || !val.hashBase64) return null;
  return val;
}

export async function saveAdminPasswordRecord(record: AdminPasswordRecord): Promise<boolean> {
  return idbSetAuthMeta(ADMIN_PASSWORD_KEY, record);
}

export function isAdminSessionUnlocked(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAdminSessionUnlocked(unlocked: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (unlocked) {
      window.sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, '1');
    } else {
      window.sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted sessionStorage environments
  }
}

export { formatLockoutRemaining, getLockoutRemainingMs };
