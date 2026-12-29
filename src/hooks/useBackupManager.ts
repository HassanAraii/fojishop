import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BackupHistoryEntry,
  BackupScheduleState,
  BackupTriggerType,
  Customer,
  Expense,
  FolderPermissionState,
  LedgerEntry,
  Supplier,
  TrashItem,
} from '../types/khata';
import {
  buildCompleteKhataBackup,
  buildDatedBackupFileName,
  createInitialBackupScheduleState,
  evaluateBackupSchedule,
  recordFailedBackupState,
  recordSuccessfulBackupState,
  shouldAttemptAutomaticBackup,
} from '../utils/backupScheduler';
import {
  checkDirectoryPermission,
  clearBackupDirectoryHandle,
  getBrowserNotificationPermission,
  isFileSystemAccessSupported,
  loadBackupDirectoryHandle,
  loadBackupScheduleState,
  pickBackupDirectory,
  requestBrowserNotificationPermission,
  saveBackupDirectoryHandle,
  saveBackupScheduleState,
  showBackupNotification,
  triggerJsonBackupDownload,
  writeVerifiedBackupToDirectory,
  type BackupDirectoryHandle,
} from '../lib/backupStorage';

interface UseBackupManagerParams {
  uid: string | null;
  dataReady: boolean;
  shopName: string;
  ownerPhone: string;
  customers: Customer[];
  suppliers: Supplier[];
  entries: LedgerEntry[];
  expenses: Expense[];
  trash: TrashItem[];
  notify: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

function makeHistoryId(): string {
  return `bk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function useBackupManager({
  uid,
  dataReady,
  shopName,
  ownerPhone,
  customers,
  suppliers,
  entries,
  expenses,
  trash,
  notify,
}: UseBackupManagerParams) {
  const [scheduleState, setScheduleState] = useState<BackupScheduleState>(() =>
    createInitialBackupScheduleState()
  );
  const [loadedUid, setLoadedUid] = useState<string | null>(null);
  const [folderPermission, setFolderPermission] = useState<FolderPermissionState>(() =>
    isFileSystemAccessSupported() ? 'unconfigured' : 'unavailable'
  );
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [lastBackupAlert, setLastBackupAlert] = useState<{
    text: string;
    tone: 'success' | 'warning' | 'error';
  } | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => getBrowserNotificationPermission());

  const dirHandleRef = useRef<BackupDirectoryHandle | null>(null);
  const stateRef = useRef<BackupScheduleState>(scheduleState);
  const autoRunInFlightRef = useRef(false);
  const notifiedDueKeyRef = useRef<string | null>(null);

  useEffect(() => {
    stateRef.current = scheduleState;
  }, [scheduleState]);

  const persistState = useCallback(
    async (next: BackupScheduleState) => {
      stateRef.current = next;
      setScheduleState(next);
      if (uid) {
        await saveBackupScheduleState(uid, next);
      }
    },
    [uid]
  );

  // Load persisted schedule, history, and folder handle whenever active account changes
  useEffect(() => {
    let active = true;
    if (!uid) {
      dirHandleRef.current = null;
      setLoadedUid(null);
      setLastBackupAlert(null);
      setFolderPermission(isFileSystemAccessSupported() ? 'unconfigured' : 'unavailable');
      return;
    }

    void (async () => {
      const [loadedState, loadedHandle] = await Promise.all([
        loadBackupScheduleState(uid),
        loadBackupDirectoryHandle(uid),
      ]);
      if (!active) return;

      // Ensure first-time schedule state is saved so the 7-day clock survives reloads
      await saveBackupScheduleState(uid, loadedState);
      dirHandleRef.current = loadedHandle;

      const perm = await checkDirectoryPermission(loadedHandle, false);
      if (!active) return;

      setFolderPermission(perm);
      stateRef.current = loadedState;
      setScheduleState(loadedState);
      setNotificationPermission(getBrowserNotificationPermission());
      setNowMs(Date.now());
      setLoadedUid(uid);
      notifiedDueKeyRef.current = null;
    })();

    return () => {
      active = false;
    };
  }, [uid]);

  // Periodically check the backup schedule while the app is open (no fake background worker)
  useEffect(() => {
    if (!uid) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [uid]);

  const evaluation = useMemo(
    () => evaluateBackupSchedule(scheduleState, nowMs),
    [scheduleState, nowMs]
  );

  const performBackup = useCallback(
    async (type: BackupTriggerType): Promise<{ ok: boolean; fileName: string | null; error: string | null }> => {
      if (!uid) {
        return { ok: false, fileName: null, error: 'No active account loaded.' };
      }
      if (isBackingUp) {
        return { ok: false, fileName: null, error: 'A backup is already running.' };
      }

      setIsBackingUp(true);
      setLastBackupAlert(null);
      const now = new Date();
      const nowStamp = now.getTime();
      const baseFileName = buildDatedBackupFileName(shopName, now);

      try {
        const backup = buildCompleteKhataBackup({
          shopName,
          ownerPhone,
          customers,
          suppliers,
          entries,
          expenses,
          trash,
          exportedAt: now.toISOString(),
        });
        const jsonText = JSON.stringify(backup, null, 2);

        const handle = dirHandleRef.current;
        const canRequestPrompt = type === 'manual';
        let perm = await checkDirectoryPermission(handle, canRequestPrompt);
        setFolderPermission(perm);

        // 1. Preferred path: write verified JSON into selected folder
        if (handle && perm === 'granted') {
          const result = await writeVerifiedBackupToDirectory(handle, baseFileName, jsonText);
          if (result.ok) {
            const entry: BackupHistoryEntry = {
              id: makeHistoryId(),
              timestamp: now.toISOString(),
              fileName: result.fileName,
              type,
              status: 'completed',
              destination: `Folder: ${handle.name}`,
              sizeBytes: result.sizeBytes,
              error: null,
            };
            const nextState = recordSuccessfulBackupState(stateRef.current, entry, nowStamp);
            await persistState(nextState);
            const msg =
              type === 'automatic'
                ? `Automatic backup saved to "${handle.name}/${result.fileName}".`
                : `Backup saved to "${handle.name}/${result.fileName}".`;
            setLastBackupAlert({ text: msg, tone: 'success' });
            notify(msg, 'success');
            if (stateRef.current.browserNotificationsEnabled) {
              showBackupNotification(
                type === 'automatic' ? 'Rooh e Rawah — Automatic Backup Saved' : 'Rooh e Rawah — Backup Saved',
                `Saved ${result.fileName} to folder "${handle.name}".`
              );
            }
            return { ok: true, fileName: result.fileName, error: null };
          }

          // Folder write failed — record failure honestly and warn user
          const failEntry: BackupHistoryEntry = {
            id: makeHistoryId(),
            timestamp: now.toISOString(),
            fileName: result.fileName,
            type,
            status: 'failed',
            destination: `Folder: ${handle.name}`,
            error: result.error || 'Could not write backup file to folder.',
          };
          await persistState(
            recordFailedBackupState(stateRef.current, failEntry, type === 'automatic')
          );
          const errMsg = `Backup to folder "${handle.name}" failed: ${failEntry.error}`;
          setLastBackupAlert({ text: errMsg, tone: 'error' });
          notify(errMsg, 'error');
          if (stateRef.current.browserNotificationsEnabled) {
            showBackupNotification('Rooh e Rawah — Backup Failed', errMsg);
          }
          return { ok: false, fileName: result.fileName, error: failEntry.error || null };
        }

        // 2. Fallback path: normal JSON download when folder API unsupported or permission unavailable
        const downloadRes = triggerJsonBackupDownload(jsonText, baseFileName);
        if (!downloadRes.ok) {
          const failEntry: BackupHistoryEntry = {
            id: makeHistoryId(),
            timestamp: now.toISOString(),
            fileName: baseFileName,
            type,
            status: 'failed',
            destination: 'Browser Download',
            error: downloadRes.error || 'Browser blocked the backup download.',
          };
          await persistState(
            recordFailedBackupState(stateRef.current, failEntry, type === 'automatic')
          );
          const errMsg = `Backup failed: ${failEntry.error}`;
          setLastBackupAlert({ text: errMsg, tone: 'error' });
          notify(errMsg, 'error');
          if (stateRef.current.browserNotificationsEnabled) {
            showBackupNotification('Rooh e Rawah — Backup Failed', errMsg);
          }
          return { ok: false, fileName: baseFileName, error: failEntry.error || null };
        }

        const folderNote =
          perm === 'unavailable'
            ? 'Automatic folder saving is unavailable in this browser; downloaded as a JSON file instead.'
            : perm === 'unconfigured'
              ? 'No backup folder selected yet; downloaded as a JSON file instead.'
              : 'Backup folder permission is needed for direct folder saving; downloaded as a JSON file instead.';

        const destinationLabel =
          perm === 'unavailable'
            ? 'Browser Download (folder saving unavailable)'
            : handle
              ? 'Browser Download (folder permission needed)'
              : 'Browser Download';

        const okEntry: BackupHistoryEntry = {
          id: makeHistoryId(),
          timestamp: now.toISOString(),
          fileName: baseFileName,
          type,
          status: 'completed',
          destination: destinationLabel,
          sizeBytes: downloadRes.sizeBytes,
          error: null,
        };
        const nextState = recordSuccessfulBackupState(stateRef.current, okEntry, nowStamp);
        await persistState(nextState);

        const message =
          type === 'automatic'
            ? `Weekly overdue backup started download (${baseFileName}). ${folderNote}`
            : `Backup downloaded (${baseFileName}). ${perm === 'unavailable' ? folderNote : ''}`.trim();

        setLastBackupAlert({
          text: message,
          tone: perm === 'unavailable' || type === 'automatic' ? 'warning' : 'success',
        });
        notify(message, perm === 'unavailable' ? 'info' : 'success');
        if (stateRef.current.browserNotificationsEnabled) {
          showBackupNotification(
            type === 'automatic' ? 'Rooh e Rawah — Backup Downloaded' : 'Rooh e Rawah — Backup Saved',
            `${baseFileName} (${destinationLabel})`
          );
        }
        return { ok: true, fileName: baseFileName, error: null };
      } finally {
        setIsBackingUp(false);
        setNowMs(Date.now());
      }
    },
    [
      uid,
      isBackingUp,
      shopName,
      ownerPhone,
      customers,
      suppliers,
      entries,
      expenses,
      trash,
      persistState,
      notify,
    ]
  );

  // One-time browser notification when entering "due" state (only if opted in)
  useEffect(() => {
    if (!uid || loadedUid !== uid || !scheduleState.remindersEnabled) return;
    if (evaluation.status !== 'due') return;
    const key = `${uid}:${scheduleState.nextBackupDueAt}:due`;
    if (notifiedDueKeyRef.current === key) return;
    notifiedDueKeyRef.current = key;
    if (scheduleState.browserNotificationsEnabled) {
      showBackupNotification(
        'Rooh e Rawah — Weekly Backup Due',
        'Your weekly shop backup is due. Export manually within 24 hours, or an automatic backup will run next.'
      );
    }
  }, [uid, loadedUid, scheduleState.remindersEnabled, scheduleState.nextBackupDueAt, scheduleState.browserNotificationsEnabled, evaluation.status]);

  // Trigger automatic backup once per overdue window (only when app is open and data is loaded)
  useEffect(() => {
    if (!uid || loadedUid !== uid || !dataReady || isBackingUp || autoRunInFlightRef.current) return;
    if (!shouldAttemptAutomaticBackup(scheduleState, nowMs)) return;

    const hasRecords = customers.length > 0 || suppliers.length > 0 || entries.length > 0;
    if (!hasRecords && !scheduleState.lastSuccessfulBackupAt) return;

    autoRunInFlightRef.current = true;
    void performBackup('automatic').finally(() => {
      autoRunInFlightRef.current = false;
    });
  }, [
    uid,
    loadedUid,
    dataReady,
    isBackingUp,
    scheduleState,
    nowMs,
    customers.length,
    suppliers.length,
    entries.length,
    performBackup,
  ]);

  const selectBackupFolder = useCallback(async () => {
    if (!uid) return { ok: false, error: 'Sign in first.' };
    const picked = await pickBackupDirectory();
    if (picked.cancelled) return { ok: false, error: null };
    if (!picked.ok || !picked.handle) {
      const msg = picked.error || 'Could not select folder.';
      setLastBackupAlert({ text: msg, tone: 'warning' });
      notify(msg, 'info');
      return { ok: false, error: msg };
    }

    const saved = await saveBackupDirectoryHandle(uid, picked.handle);
    dirHandleRef.current = picked.handle;
    const perm = await checkDirectoryPermission(picked.handle, false);
    setFolderPermission(perm);

    const nextState: BackupScheduleState = {
      ...stateRef.current,
      folderName: picked.handle.name,
    };
    await persistState(nextState);

    const note = saved
      ? `Backup folder set to "${picked.handle.name}".`
      : `Selected "${picked.handle.name}" for this session, but browser blocked remembering it after reload.`;
    setLastBackupAlert({ text: note, tone: saved ? 'success' : 'warning' });
    notify(note, saved ? 'success' : 'info');
    return { ok: true, error: null };
  }, [uid, persistState, notify]);

  const regrantFolderPermission = useCallback(async () => {
    const handle = dirHandleRef.current;
    if (!handle) {
      return selectBackupFolder();
    }
    const perm = await checkDirectoryPermission(handle, true);
    setFolderPermission(perm);
    if (perm === 'granted') {
      const msg = `Permission granted for backup folder "${handle.name}".`;
      setLastBackupAlert({ text: msg, tone: 'success' });
      notify(msg, 'success');
      return { ok: true, error: null };
    }
    const msg = 'Folder write permission was not granted. Manual JSON download remains available.';
    setLastBackupAlert({ text: msg, tone: 'warning' });
    notify(msg, 'info');
    return { ok: false, error: msg };
  }, [selectBackupFolder, notify]);

  const clearBackupFolder = useCallback(async () => {
    if (!uid) return;
    dirHandleRef.current = null;
    await clearBackupDirectoryHandle(uid);
    setFolderPermission(isFileSystemAccessSupported() ? 'unconfigured' : 'unavailable');
    await persistState({ ...stateRef.current, folderName: null });
    notify('Removed saved backup folder. Backups will download normally.', 'info');
  }, [uid, persistState, notify]);

  const setRemindersEnabled = useCallback(
    async (enabled: boolean) => {
      await persistState({
        ...stateRef.current,
        remindersEnabled: enabled,
      });
      notify(
        enabled ? 'Weekly backup reminders enabled.' : 'Weekly backup reminders turned off.',
        'info'
      );
    },
    [persistState, notify]
  );

  const toggleBrowserNotifications = useCallback(
    async (enable: boolean) => {
      if (!enable) {
        await persistState({
          ...stateRef.current,
          browserNotificationsEnabled: false,
        });
        notify('Browser backup notifications turned off.', 'info');
        return;
      }
      const perm = await requestBrowserNotificationPermission();
      setNotificationPermission(perm);
      if (perm === 'granted') {
        await persistState({
          ...stateRef.current,
          browserNotificationsEnabled: true,
        });
        notify('Browser backup notifications enabled.', 'success');
      } else {
        await persistState({
          ...stateRef.current,
          browserNotificationsEnabled: false,
        });
        notify(
          perm === 'unsupported'
            ? 'This browser does not support desktop notifications.'
            : 'Notification permission was not granted. In-app reminders stay active.',
          'info'
        );
      }
    },
    [persistState, notify]
  );

  return {
    scheduleState,
    evaluation,
    folderPermission,
    folderApiSupported: isFileSystemAccessSupported(),
    notificationPermission,
    isBackingUp,
    lastBackupAlert,
    dismissBackupAlert: () => setLastBackupAlert(null),
    runManualBackup: () => performBackup('manual'),
    selectBackupFolder,
    regrantFolderPermission,
    clearBackupFolder,
    setRemindersEnabled,
    toggleBrowserNotifications,
  };
}
