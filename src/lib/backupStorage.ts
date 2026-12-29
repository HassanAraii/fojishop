import type { BackupScheduleState, FolderPermissionState } from '../types/khata';
import {
  createInitialBackupScheduleState,
  ensureUniqueBackupFileName,
} from '../utils/backupScheduler';
import { idbDeleteAuthMeta, idbGetAuthMeta, idbSetAuthMeta } from './indexedDbStore';

const SCHEDULE_PREFIX = 'backup_schedule:';
const DIR_HANDLE_PREFIX = 'backup_dir_handle:';

// Minimal structural typing for File System Access API (not present in all DOM lib configs)
export interface BackupDirectoryHandle {
  name: string;
  queryPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<BackupFileHandle>;
  keys?: () => AsyncIterable<string>;
}

interface BackupFileHandle {
  createWritable: () => Promise<{
    write: (data: string | Blob) => Promise<void>;
    close: () => Promise<void>;
  }>;
  getFile: () => Promise<File>;
}

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

export async function loadBackupScheduleState(uid: string): Promise<BackupScheduleState> {
  if (!uid) return createInitialBackupScheduleState();
  const saved = await idbGetAuthMeta<BackupScheduleState>(`${SCHEDULE_PREFIX}${uid}`);
  if (!saved || typeof saved !== 'object' || typeof saved.nextBackupDueAt !== 'string') {
    return createInitialBackupScheduleState();
  }
  return {
    remindersEnabled: saved.remindersEnabled !== false,
    browserNotificationsEnabled: Boolean(saved.browserNotificationsEnabled),
    scheduleAnchorAt:
      typeof saved.scheduleAnchorAt === 'string'
        ? saved.scheduleAnchorAt
        : new Date().toISOString(),
    lastSuccessfulBackupAt:
      typeof saved.lastSuccessfulBackupAt === 'string' ? saved.lastSuccessfulBackupAt : null,
    nextBackupDueAt: saved.nextBackupDueAt,
    lastAutoAttemptForDueAt:
      typeof saved.lastAutoAttemptForDueAt === 'string' ? saved.lastAutoAttemptForDueAt : null,
    folderName: typeof saved.folderName === 'string' ? saved.folderName : null,
    history: Array.isArray(saved.history) ? saved.history : [],
  };
}

export async function saveBackupScheduleState(
  uid: string,
  state: BackupScheduleState
): Promise<boolean> {
  if (!uid) return false;
  return idbSetAuthMeta(`${SCHEDULE_PREFIX}${uid}`, state);
}

export async function loadBackupDirectoryHandle(
  uid: string
): Promise<BackupDirectoryHandle | null> {
  if (!uid || !isFileSystemAccessSupported()) return null;
  try {
    const handle = await idbGetAuthMeta<BackupDirectoryHandle>(`${DIR_HANDLE_PREFIX}${uid}`);
    if (!handle || typeof handle !== 'object' || typeof handle.getFileHandle !== 'function') {
      return null;
    }
    return handle;
  } catch {
    return null;
  }
}

export async function saveBackupDirectoryHandle(
  uid: string,
  handle: BackupDirectoryHandle
): Promise<boolean> {
  if (!uid) return false;
  return idbSetAuthMeta(`${DIR_HANDLE_PREFIX}${uid}`, handle);
}

export async function clearBackupDirectoryHandle(uid: string): Promise<void> {
  if (!uid) return;
  await idbDeleteAuthMeta(`${DIR_HANDLE_PREFIX}${uid}`);
}

export async function pickBackupDirectory(): Promise<{
  ok: boolean;
  handle: BackupDirectoryHandle | null;
  error: string | null;
  cancelled: boolean;
}> {
  if (!isFileSystemAccessSupported()) {
    return {
      ok: false,
      handle: null,
      error:
        'This browser does not support automatic folder saving. Backups will use normal JSON downloads instead.',
      cancelled: false,
    };
  }
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts: {
          mode: 'readwrite';
          startIn?: string;
        }) => Promise<BackupDirectoryHandle>;
      }
    ).showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite', startIn: 'documents' });
    return { ok: true, handle, error: null, cancelled: false };
  } catch (err) {
    const name =
      typeof err === 'object' && err !== null && 'name' in err
        ? String((err as { name?: unknown }).name)
        : '';
    if (name === 'AbortError') {
      return { ok: false, handle: null, error: null, cancelled: true };
    }
    return {
      ok: false,
      handle: null,
      error:
        err instanceof Error
          ? err.message
          : 'Could not select backup folder. You can still use manual JSON export.',
      cancelled: false,
    };
  }
}

export async function checkDirectoryPermission(
  handle: BackupDirectoryHandle | null,
  requestPrompt: boolean = false
): Promise<FolderPermissionState> {
  if (!isFileSystemAccessSupported()) return 'unavailable';
  if (!handle) return 'unconfigured';
  try {
    if (typeof handle.queryPermission === 'function') {
      const current = await handle.queryPermission({ mode: 'readwrite' });
      if (current === 'granted') return 'granted';
      if (current === 'prompt' && requestPrompt && typeof handle.requestPermission === 'function') {
        const requested = await handle.requestPermission({ mode: 'readwrite' });
        return requested;
      }
      return current;
    }
    return 'granted';
  } catch {
    return 'denied';
  }
}

/**
 * Writes a JSON backup to the selected folder using a guaranteed unique filename
 * (never overwrites existing backups) and verifies written file size before returning ok.
 */
export async function writeVerifiedBackupToDirectory(
  handle: BackupDirectoryHandle,
  baseFileName: string,
  jsonText: string
): Promise<{
  ok: boolean;
  fileName: string;
  sizeBytes: number;
  error: string | null;
}> {
  try {
    const existingNames: string[] = [];
    if (typeof handle.keys === 'function') {
      try {
        for await (const key of handle.keys()) {
          existingNames.push(key);
        }
      } catch {
        // Fallback: if listing isn't allowed, base timestamped name still avoids collisions
      }
    }
    const finalFileName = ensureUniqueBackupFileName(baseFileName, existingNames);
    const expectedBytes = new TextEncoder().encode(jsonText).byteLength;
    const fileHandle = await handle.getFileHandle(finalFileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(jsonText);
    await writable.close();

    // Verify file exists and matches written byte size
    const verifiedFile = await fileHandle.getFile();
    if (!verifiedFile || verifiedFile.size <= 0 || verifiedFile.size !== expectedBytes) {
      return {
        ok: false,
        fileName: finalFileName,
        sizeBytes: verifiedFile?.size ?? 0,
        error: 'Backup file could not be verified after writing.',
      };
    }

    return {
      ok: true,
      fileName: finalFileName,
      sizeBytes: verifiedFile.size,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      fileName: baseFileName,
      sizeBytes: 0,
      error:
        err instanceof Error
          ? err.message
          : 'Could not write backup file to the selected folder.',
    };
  }
}

/**
 * Fallback normal browser JSON download when File System Access API is unavailable
 * or folder permission is not granted.
 */
export function triggerJsonBackupDownload(
  jsonText: string,
  fileName: string
): { ok: boolean; sizeBytes: number; error: string | null } {
  try {
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true, sizeBytes: blob.size, error: null };
  } catch (err) {
    return {
      ok: false,
      sizeBytes: 0,
      error: err instanceof Error ? err.message : 'Browser blocked the JSON download.',
    };
  }
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * Shows an optional browser notification containing only backup status/date
 * (never includes shop financial data).
 */
export function showBackupNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(title, { body });
  } catch {
    // Ignore environments where Notification constructor is restricted
  }
}
