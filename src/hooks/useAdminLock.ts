import { useCallback, useEffect, useState } from 'react';
import {
  type AdminPasswordRecord,
  createAdminPasswordRecord,
  isAdminSessionUnlocked,
  loadAdminPasswordRecord,
  saveAdminPasswordRecord,
  setAdminSessionUnlocked,
  validateAdminPasswordSetup,
  verifyAdminPassword,
} from '../lib/adminPassword';

export interface ChangeAdminPasswordParams {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
  isOnlineVerifiedOwner: boolean;
  resetViaVerifiedGoogle?: boolean;
}

export function useAdminLock() {
  const [adminReady, setAdminReady] = useState(false);
  const [adminRecord, setAdminRecord] = useState<AdminPasswordRecord | null>(null);
  const [adminUnlocked, setAdminUnlocked] = useState(false);
  const [recoveredViaGoogle, setRecoveredViaGoogle] = useState(false);

  useEffect(() => {
    let active = true;
    void loadAdminPasswordRecord()
      .then((record) => {
        if (!active) return;
        setAdminRecord(record);
        // Never allow bypassing initial setup via a stale sessionStorage flag
        if (record && isAdminSessionUnlocked()) {
          setAdminUnlocked(true);
        } else {
          setAdminSessionUnlocked(false);
          setAdminUnlocked(false);
        }
      })
      .finally(() => {
        if (active) setAdminReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const hasPasswordSet = Boolean(adminRecord);

  const setupInitialPassword = useCallback(
    async (password: string): Promise<{ ok: boolean; error: string | null }> => {
      try {
        const record = await createAdminPasswordRecord(password);
        const saved = await saveAdminPasswordRecord(record);
        if (!saved) {
          return {
            ok: false,
            error: 'Could not save Admin Password in browser storage. Check available space and try again.',
          };
        }
        const verified = await loadAdminPasswordRecord();
        if (!verified || verified.hashBase64 !== record.hashBase64) {
          return {
            ok: false,
            error: 'Browser storage did not retain the saved Admin Password. Please try again.',
          };
        }
        setAdminRecord(verified);
        setAdminSessionUnlocked(true);
        setAdminUnlocked(true);
        setRecoveredViaGoogle(false);
        return { ok: true, error: null };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not save Admin Password.',
        };
      }
    },
    []
  );

  const loginWithPassword = useCallback(
    async (
      password: string
    ): Promise<{ ok: boolean; error: string | null; lockoutRemainingMs: number }> => {
      const latest = (await loadAdminPasswordRecord()) ?? adminRecord;
      if (!latest) {
        return {
          ok: false,
          error: 'No Admin Password is set yet. Reload the page to create one.',
          lockoutRemainingMs: 0,
        };
      }
      const result = await verifyAdminPassword(password, latest);
      await saveAdminPasswordRecord(result.nextRecord);
      setAdminRecord(result.nextRecord);
      if (result.ok) {
        setAdminSessionUnlocked(true);
        setAdminUnlocked(true);
        setRecoveredViaGoogle(false);
      }
      return {
        ok: result.ok,
        error: result.error,
        lockoutRemainingMs: result.lockoutRemainingMs,
      };
    },
    [adminRecord]
  );

  const lockAdminSession = useCallback(() => {
    setAdminSessionUnlocked(false);
    setAdminUnlocked(false);
    setRecoveredViaGoogle(false);
  }, []);

  const unlockAfterVerifiedGoogle = useCallback(() => {
    setAdminSessionUnlocked(true);
    setAdminUnlocked(true);
    setRecoveredViaGoogle(true);
  }, []);

  const changeAdminPassword = useCallback(
    async ({
      currentPassword,
      newPassword,
      confirmPassword,
      isOnlineVerifiedOwner,
      resetViaVerifiedGoogle = false,
    }: ChangeAdminPasswordParams): Promise<{ ok: boolean; error: string | null }> => {
      if (!isOnlineVerifiedOwner) {
        return {
          ok: false,
          error:
            'Connect online and sign in with the authorized Google account (rawahroohe43@gmail.com) to change the Admin Password.',
        };
      }

      const setupErr = validateAdminPasswordSetup(newPassword, confirmPassword);
      if (setupErr) {
        return { ok: false, error: setupErr };
      }

      const latest = (await loadAdminPasswordRecord()) ?? adminRecord;
      if (latest && !resetViaVerifiedGoogle) {
        if (!currentPassword) {
          return { ok: false, error: 'Enter your current Admin Password.' };
        }
        const check = await verifyAdminPassword(currentPassword, latest);
        await saveAdminPasswordRecord(check.nextRecord);
        setAdminRecord(check.nextRecord);
        if (!check.ok) {
          return {
            ok: false,
            error: check.error || 'Current Admin Password is incorrect.',
          };
        }
      }

      try {
        const nextRecord = await createAdminPasswordRecord(newPassword);
        const saved = await saveAdminPasswordRecord(nextRecord);
        if (!saved) {
          return {
            ok: false,
            error: 'Could not save new Admin Password in browser storage. Please try again.',
          };
        }
        const verified = await loadAdminPasswordRecord();
        if (!verified || verified.hashBase64 !== nextRecord.hashBase64) {
          return {
            ok: false,
            error: 'Browser storage did not retain the updated Admin Password.',
          };
        }
        setAdminRecord(verified);
        setAdminSessionUnlocked(true);
        setAdminUnlocked(true);
        setRecoveredViaGoogle(false);
        return { ok: true, error: null };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not update Admin Password.',
        };
      }
    },
    [adminRecord]
  );

  return {
    adminReady,
    hasPasswordSet,
    adminUnlocked,
    recoveredViaGoogle,
    lockoutUntilMs: adminRecord?.lockoutUntilMs ?? 0,
    setupInitialPassword,
    loginWithPassword,
    lockAdminSession,
    unlockAfterVerifiedGoogle,
    changeAdminPassword,
  };
}
