import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  FileDown,
  FileUp,
  FolderOpen,
  HardDrive,
  History,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { StorageHealth } from '../lib/indexedDbStore';
import type {
  BackupImportReport,
  BackupScheduleEvaluation,
  BackupScheduleState,
  FolderPermissionState,
  SyncConflict,
  SyncState,
} from '../types/khata';
import { ADMIN_PASSWORD_MIN_LENGTH } from '../lib/adminPassword';
import { formatRemainingDuration } from '../utils/backupScheduler';
import { LIMITS } from '../utils/khata';
import { PWAInstallButton } from './PWAInstallButton';

interface BackupsSyncViewProps {
  shopName: string;
  ownerPhone: string;
  userEmail: string | null;
  syncState: SyncState;
  storageHealth: StorageHealth | null;
  conflicts: SyncConflict[];
  counts: {
    customers: number;
    suppliers: number;
    entries: number;
    trash: number;
  };
  onSaveProfile: (shopName: string, ownerPhone: string) => void;
  onSyncNow: () => void;
  onForceFullResync?: () => void;
  lastSyncMode?: 'delta' | 'full' | 'cache' | null;
  onSignInGoogle: () => void;
  onSignOut: () => void;
  pinEnabled: boolean;
  canManagePin: boolean;
  onEnableOrChangePin: (pin: string) => Promise<{ ok: boolean; error: string | null }>;
  onDisablePin: () => Promise<{ ok: boolean; error: string | null }>;
  hasAdminPassword: boolean;
  canManageAdminPassword: boolean;
  adminRecoveredViaGoogle?: boolean;
  onChangeAdminPassword: (params: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
    resetViaVerifiedGoogle?: boolean;
  }) => Promise<{ ok: boolean; error: string | null }>;
  onExportFullBackup: () => void;
  onImportFile: (file: File, mode: 'merge' | 'restore') => Promise<BackupImportReport>;
  onResolveConflict: (conflictId: string, resolution: 'local' | 'cloud') => void;
  onLoadDemoData: () => void;
  onOpenTrash: () => void;
  backupSchedule: BackupScheduleState;
  backupEvaluation: BackupScheduleEvaluation;
  folderPermission: FolderPermissionState;
  folderApiSupported: boolean;
  notificationPermission: NotificationPermission | 'unsupported';
  isBackingUp: boolean;
  lastBackupAlert: { text: string; tone: 'success' | 'warning' | 'error' } | null;
  onBackupNow: () => void;
  onSelectBackupFolder: () => void;
  onRegrantFolderPermission: () => void;
  onClearBackupFolder: () => void;
  onSetRemindersEnabled: (enabled: boolean) => void;
  onToggleBrowserNotifications: (enabled: boolean) => void;
}

function formatBytesMB(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return 'Unavailable';
  const mb = bytes / (1024 * 1024);
  if (mb < 0.01 && bytes > 0) return '< 0.01 MB';
  return `${mb.toFixed(mb >= 100 ? 0 : 2)} MB`;
}

export const BackupsSyncView: React.FC<BackupsSyncViewProps> = ({
  shopName,
  ownerPhone,
  userEmail,
  syncState,
  storageHealth,
  conflicts,
  counts,
  onSaveProfile,
  onSyncNow,
  onForceFullResync,
  lastSyncMode = null,
  onSignInGoogle,
  onSignOut,
  pinEnabled,
  canManagePin,
  onEnableOrChangePin,
  onDisablePin,
  hasAdminPassword,
  canManageAdminPassword,
  adminRecoveredViaGoogle = false,
  onChangeAdminPassword,
  onExportFullBackup,
  onImportFile,
  onResolveConflict,
  onLoadDemoData,
  onOpenTrash,
  backupSchedule,
  backupEvaluation,
  folderPermission,
  folderApiSupported,
  notificationPermission,
  isBackingUp,
  lastBackupAlert,
  onBackupNow,
  onSelectBackupFolder,
  onRegrantFolderPermission,
  onClearBackupFolder,
  onSetRemindersEnabled,
  onToggleBrowserNotifications,
}) => {
  const [draftShop, setDraftShop] = useState(shopName);
  const [draftPhone, setDraftPhone] = useState(ownerPhone);
  const [importError, setImportError] = useState<string | null>(null);
  const [importReport, setImportReport] = useState<BackupImportReport | null>(null);
  const [importMode, setImportMode] = useState<'merge' | 'restore'>('merge');
  const [pendingRestoreConfirm, setPendingRestoreConfirm] = useState(false);
  const [pendingSignOutConfirm, setPendingSignOutConfirm] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [showPinForm, setShowPinForm] = useState(false);
  const [pinDraft, setPinDraft] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [pinFeedback, setPinFeedback] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [savingPin, setSavingPin] = useState(false);
  const [showAdminForm, setShowAdminForm] = useState(adminRecoveredViaGoogle);
  const [adminCurrentDraft, setAdminCurrentDraft] = useState('');
  const [adminNewDraft, setAdminNewDraft] = useState('');
  const [adminConfirmDraft, setAdminConfirmDraft] = useState('');
  const [adminShowCurrent, setAdminShowCurrent] = useState(false);
  const [adminShowNew, setAdminShowNew] = useState(false);
  const [adminShowConfirm, setAdminShowConfirm] = useState(false);
  const [adminResetViaGoogle, setAdminResetViaGoogle] = useState(adminRecoveredViaGoogle);
  const [adminFeedback, setAdminFeedback] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [savingAdmin, setSavingAdmin] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const hasUnsyncedChanges = syncState.hasPendingWrites || syncState.pendingLocalCount > 0;

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinFeedback(null);
    if (!/^\d{4}$/.test(pinDraft)) {
      setPinFeedback({ text: 'PIN must be exactly 4 digits (0-9).', tone: 'err' });
      return;
    }
    if (pinDraft !== pinConfirm) {
      setPinFeedback({ text: 'Both PIN fields must match.', tone: 'err' });
      return;
    }
    setSavingPin(true);
    try {
      const res = await onEnableOrChangePin(pinDraft);
      if (res.ok) {
        setPinDraft('');
        setPinConfirm('');
        setShowPinForm(false);
        setPinFeedback({ text: 'Offline 4-digit PIN lock is active on this device.', tone: 'ok' });
      } else {
        setPinFeedback({ text: res.error || 'Could not save PIN.', tone: 'err' });
      }
    } finally {
      setSavingPin(false);
    }
  };

  const handleTurnOffPin = async () => {
    setPinFeedback(null);
    setSavingPin(true);
    try {
      const res = await onDisablePin();
      if (res.ok) {
        setShowPinForm(false);
        setPinFeedback({ text: 'Offline PIN lock turned off.', tone: 'ok' });
      } else {
        setPinFeedback({ text: res.error || 'Could not disable PIN.', tone: 'err' });
      }
    } finally {
      setSavingPin(false);
    }
  };

  const handleSaveAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminFeedback(null);
    setSavingAdmin(true);
    try {
      const res = await onChangeAdminPassword({
        currentPassword: adminCurrentDraft,
        newPassword: adminNewDraft,
        confirmPassword: adminConfirmDraft,
        resetViaVerifiedGoogle: adminResetViaGoogle || !hasAdminPassword,
      });
      if (res.ok) {
        setAdminCurrentDraft('');
        setAdminNewDraft('');
        setAdminConfirmDraft('');
        setAdminResetViaGoogle(false);
        setShowAdminForm(false);
        setAdminFeedback({
          text: 'Admin Password updated safely on this device.',
          tone: 'ok',
        });
      } else {
        setAdminFeedback({
          text: res.error || 'Could not update Admin Password.',
          tone: 'err',
        });
      }
    } finally {
      setSavingAdmin(false);
    }
  };

  const triggerFilePicker = (mode: 'merge' | 'restore') => {
    setImportMode(mode);
    setPendingRestoreConfirm(false);
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportReport(null);
    setIsImporting(true);
    try {
      const report = await onImportFile(file, importMode);
      setImportReport(report);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not import backup file.');
    } finally {
      setIsImporting(false);
      e.target.value = '';
    }
  };

  const handleProfileSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveProfile(draftShop, draftPhone);
  };

  const formatStamp = (iso: string | null | undefined) =>
    iso
      ? new Date(iso).toLocaleString('en-PK', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })
      : 'Not yet';

  const lastDownloadLabel = formatStamp(syncState.lastDownloadAt);
  const lastUploadLabel = formatStamp(syncState.lastUploadAt);

  const connectionLabel =
    syncState.syncPhase === 'offline' || !syncState.isOnline
      ? 'Offline — Saved locally'
      : syncState.syncPhase === 'error' || syncState.syncError
        ? 'Error — Synchronization failed; local copy preserved'
        : syncState.syncPhase === 'syncing' || syncState.isSyncing
          ? 'Syncing — Uploading or downloading'
          : syncState.syncPhase === 'pending' ||
              syncState.hasPendingWrites ||
              syncState.pendingLocalCount > 0
            ? 'Pending — Waiting for internet synchronization'
            : 'Synced — Confirmed by Firestore';

  const cloudMissingCustomers =
    syncState.cloudCustomerCount !== null &&
    syncState.cloudCustomerCount !== undefined &&
    syncState.cloudCustomerCount > (syncState.localCustomerCount ?? counts.customers);
  const cloudMissingSuppliers =
    syncState.cloudSupplierCount !== null &&
    syncState.cloudSupplierCount !== undefined &&
    syncState.cloudSupplierCount > (syncState.localSupplierCount ?? counts.suppliers);
  const cloudMissingEntries =
    syncState.cloudEntryCount !== null &&
    syncState.cloudEntryCount !== undefined &&
    syncState.cloudEntryCount > (syncState.localEntryCount ?? counts.entries);
  const hasMissingCloudRecords =
    cloudMissingCustomers || cloudMissingSuppliers || cloudMissingEntries;

  const persistedLabel = !storageHealth?.supported
    ? 'Not reported by this browser'
    : storageHealth.persisted === true
      ? 'Protected (persistent storage granted)'
      : storageHealth.persisted === false
        ? 'Not guaranteed (browser may clear if disk is low)'
        : 'Unknown';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#111815]">Offline Sync & Backups</h1>
        <p className="mt-1 text-sm text-[#5d6c65]">
          How your khata stays safe on this device when internet is down and auto-syncs when online.
        </p>
      </div>

      {/* Sync Status & Offline Architecture */}
      <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#111815]">
              {syncState.mode === 'cloud' ? (
                <Cloud className="h-4 w-4 text-[#196144]" aria-hidden="true" />
              ) : (
                <HardDrive className="h-4 w-4 text-[#9a5700]" aria-hidden="true" />
              )}
              <span>
                {syncState.mode === 'cloud'
                  ? `Automatic two-way sync (${userEmail || 'Google account'})`
                  : `Offline account unlocked (${userEmail || 'Google account'})`}
              </span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-[#4f5e58]">
              Every customer, supplier, and saman entry saves automatically in Firestore and your
              device&apos;s IndexedDB storage for this same Google account. Work normally offline—when
              internet returns, pending changes upload automatically with no manual Sync button needed.
            </p>
            <p className="mt-2 text-xs text-[#64736c]">
              Status: <strong>{connectionLabel}</strong>
              {syncState.mode === 'cloud' && lastSyncMode
                ? ` · Mode: ${
                    lastSyncMode === 'delta'
                      ? 'Incremental delta'
                      : lastSyncMode === 'full'
                        ? 'Full cursor sync'
                        : 'Local cache'
                  }`
                : ''}
            </p>
            <p className="mt-1 text-xs text-[#64736c]">
              Initial offline download:{' '}
              <strong>
                {syncState.initialDownloadComplete
                  ? 'Complete'
                  : syncState.isSyncing && syncState.isOnline
                    ? syncState.downloadProgressLabel || 'Downloading...'
                    : 'Not finished yet — stay online to download all history'}
              </strong>
            </p>
            <p className="mt-1 text-xs text-[#64736c]">
              Last download: <span className="font-mono">{lastDownloadLabel}</span> · Last upload:{' '}
              <span className="font-mono">{lastUploadLabel}</span> · Pending uploads:{' '}
              <strong className="font-mono">{syncState.pendingLocalCount}</strong>
            </p>
            {syncState.syncError && (
              <p role="alert" className="mt-1.5 text-xs font-medium text-[#b91c1c]">
                Sync error: {syncState.syncError}
              </p>
            )}
            {hasMissingCloudRecords && (
              <p role="status" className="mt-1.5 text-xs font-medium text-[#9a5700]">
                Some cloud records have not been downloaded to this device yet. Connect online and
                press Full re-sync to fetch every record.
              </p>
            )}
            <p className="mt-1 text-xs text-[#64736c]">
              Device storage: <strong>{persistedLabel}</strong>
              {storageHealth?.usageBytes !== null && storageHealth?.quotaBytes !== null
                ? ` · ${formatBytesMB(storageHealth?.usageBytes ?? null)} used of ${formatBytesMB(storageHealth?.quotaBytes ?? null)}`
                : ''}
            </p>
            <ul className="mt-2.5 space-y-1 border-t border-[#eef2ef] pt-2.5 text-[11px] leading-relaxed text-[#64736c]">
              <li>
                <strong>1. Cloud database storage (Firestore):</strong> keeps all synced history
                permanently until you intentionally delete it (no auto-expiry).
              </li>
              <li>
                <strong>2. Monthly outbound transfer (10 GiB):</strong> resets every month and never
                deletes stored records.
              </li>
              <li>
                <strong>3. Daily read/write quotas:</strong> reset daily (midnight Pacific) and
                never delete stored records.
              </li>
              <li>
                <strong>4. Local device storage (IndexedDB):</strong> offline copy on this device
                only; clearing browser data never deletes Firestore cloud records.
              </li>
            </ul>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <PWAInstallButton showInstalledBadge />
            {syncState.mode === 'cloud' ? (
              <>
                {syncState.syncError && (
                  <button
                    type="button"
                    disabled={syncState.isSyncing || !syncState.isOnline}
                    onClick={onSyncNow}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${syncState.isSyncing ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Retry sync</span>
                  </button>
                )}
                {onForceFullResync && (
                  <button
                    type="button"
                    disabled={syncState.isSyncing || !syncState.isOnline}
                    onClick={onForceFullResync}
                    className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-3 py-2 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3] disabled:opacity-50"
                  >
                    Full re-sync
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (hasUnsyncedChanges) {
                      setPendingSignOutConfirm((prev) => !prev);
                    } else {
                      onSignOut();
                    }
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3.5 py-2 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              </>
            ) : (
              <>
                {syncState.isOnline && (
                  <button
                    type="button"
                    onClick={onSignInGoogle}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
                  >
                    <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sign in with Google to sync</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (hasUnsyncedChanges) {
                      setPendingSignOutConfirm((prev) => !prev);
                    } else {
                      onSignOut();
                    }
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3.5 py-2 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              </>
            )}
          </div>
        </div>

        {pendingSignOutConfirm && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-[#e7d6b1] bg-[#fffaf0] p-3.5 text-xs text-[#5c4311]"
          >
            <p className="font-semibold">You have unsynced changes on this device</p>
            <p className="mt-1">
              Signing out will <strong>not</strong> delete your local or cloud records, but offline
              access will stay locked until you sign back in with Google online.
            </p>
            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPendingSignOutConfirm(false);
                  onSignOut();
                }}
                className="cursor-pointer rounded-md bg-[#b45309] px-3 py-1.5 font-semibold text-white hover:bg-[#92400e]"
              >
                Sign out safely
              </button>
              <button
                type="button"
                onClick={() => setPendingSignOutConfirm(false)}
                className="cursor-pointer rounded-md border border-[#d4ddd8] bg-white px-3 py-1.5 font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="mt-5 grid grid-cols-2 gap-4 border-t border-[#eef2ef] pt-5 sm:grid-cols-4">
          <div>
            <p className="text-xs text-[#64736c]">Customers (local)</p>
            <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#111815]">
              {counts.customers}
            </p>
            <p className="text-[11px] text-[#64736c]">
              Cloud:{' '}
              <span className="font-mono">
                {syncState.cloudCustomerCount !== null && syncState.cloudCustomerCount !== undefined
                  ? syncState.cloudCustomerCount
                  : '—'}
              </span>
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64736c]">Suppliers (local)</p>
            <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#111815]">
              {counts.suppliers}
            </p>
            <p className="text-[11px] text-[#64736c]">
              Cloud:{' '}
              <span className="font-mono">
                {syncState.cloudSupplierCount !== null && syncState.cloudSupplierCount !== undefined
                  ? syncState.cloudSupplierCount
                  : '—'}
              </span>
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64736c]">Ledger entries (local)</p>
            <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#111815]">
              {counts.entries}
            </p>
            <p className="text-[11px] text-[#64736c]">
              Cloud:{' '}
              <span className="font-mono">
                {syncState.cloudEntryCount !== null && syncState.cloudEntryCount !== undefined
                  ? syncState.cloudEntryCount
                  : '—'}
              </span>
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={onOpenTrash}
              className="group flex cursor-pointer flex-col items-start text-left"
            >
              <p className="inline-flex h-4 items-center gap-1 text-xs leading-4 text-[#64736c] group-hover:text-[#b91c1c]">
                <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Trash box</span>
              </p>
              <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#111815] group-hover:text-[#b91c1c]">
                {counts.trash}
              </p>
            </button>
          </div>
        </div>
      </section>

      {/* Pending Multi-Device Conflicts */}
      {conflicts.length > 0 && (
        <section
          aria-label="Sync conflicts"
          className="rounded-xl border border-[#f1c7c2] bg-[#fdf7f6] p-6"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-[#991b1b]">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {conflicts.length} edit conflict{conflicts.length === 1 ? '' : 's'} need your choice
            </span>
          </div>
          <p className="mt-1 text-xs text-[#6c3c36]">
            Another device changed these records while you were editing. Nothing was overwritten
            silently—choose which copy to keep.
          </p>
          <div className="mt-4 space-y-3">
            {conflicts.map((conflict) => (
              <div
                key={conflict.id}
                className="rounded-lg border border-[#e9d2cf] bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[#111815]">
                      {conflict.title}{' '}
                      <span className="font-normal text-[#64736c]">({conflict.recordType})</span>
                    </p>
                    <p className="mt-1 text-xs text-[#3b4a44]">
                      <strong>Your edit:</strong> {conflict.localSummary}
                    </p>
                    <p className="mt-0.5 text-xs text-[#5d6c65]">
                      <strong>Latest cloud:</strong> {conflict.cloudSummary}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onResolveConflict(conflict.id, 'local')}
                      className="cursor-pointer rounded-lg bg-[#196144] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#144d36]"
                    >
                      Keep mine
                    </button>
                    <button
                      type="button"
                      onClick={() => onResolveConflict(conflict.id, 'cloud')}
                      className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
                    >
                      Keep cloud
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Weekly Backup Schedule, Auto-Save Folder & History */}
      <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <div className="flex items-center gap-2 text-base font-semibold text-[#111815]">
              <History className="h-4 w-4 text-[#196144]" aria-hidden="true" />
              <span>Weekly Backup Reminder &amp; Auto-Save</span>
            </div>
            <p className="mt-1 text-sm text-[#5d6c65]">
              Reminds you every 7 days, gives you 24 hours to export manually, and then tries an
              automatic local JSON backup while the app is open.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isBackingUp}
              onClick={onBackupNow}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white hover:bg-[#144d36] disabled:opacity-60"
            >
              <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isBackingUp ? 'Backing up...' : 'Backup Now'}</span>
            </button>
          </div>
        </div>

        {(backupEvaluation.status === 'due' || backupEvaluation.status === 'overdue') && (
          <div
            role="status"
            className={`mt-4 rounded-lg border px-4 py-3 text-xs ${
              backupEvaluation.status === 'overdue'
                ? 'border-[#f1c7c2] bg-[#fdf7f6] text-[#991b1b]'
                : 'border-[#e7d6b1] bg-[#fffaf0] text-[#5c4311]'
            }`}
          >
            <p className="font-semibold">
              {backupEvaluation.status === 'overdue'
                ? 'Weekly backup is overdue — 24-hour grace period has ended.'
                : 'Your weekly shop backup is due.'}
            </p>
            <p className="mt-0.5 leading-relaxed">
              {backupEvaluation.status === 'due'
                ? `You have ${formatRemainingDuration(backupEvaluation.graceRemainingMs)} left to run a manual export before an automatic local backup is attempted.`
                : 'Run Backup Now to save a verified local JSON copy and reset your 7-day schedule.'}
            </p>
          </div>
        )}

        {lastBackupAlert && (
          <p
            role="status"
            className={`mt-3 rounded-lg border px-3.5 py-2 text-xs font-medium ${
              lastBackupAlert.tone === 'success'
                ? 'border-[#c9dfd4] bg-[#f1f7f4] text-[#144d36]'
                : lastBackupAlert.tone === 'error'
                  ? 'border-[#f1c7c2] bg-[#fdf7f6] text-[#991b1b]'
                  : 'border-[#e7d6b1] bg-[#fffaf0] text-[#5c4311]'
            }`}
          >
            {lastBackupAlert.text}
          </p>
        )}

        {!syncState.initialDownloadComplete && syncState.isOnline && syncState.mode === 'cloud' && (
          <p className="mt-3 text-xs text-[#9a5700]">
            Note: Initial cloud history download has not finished yet. Stay online until it completes
            so backups include every historical record.
          </p>
        )}

        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-[#eef2ef] pt-5 sm:grid-cols-3">
          <div>
            <p className="text-xs text-[#64736c]">Last successful backup</p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-[#111815]">
              {formatStamp(backupSchedule.lastSuccessfulBackupAt)}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64736c]">Next scheduled backup</p>
            <p className="mt-0.5 font-mono text-sm font-semibold text-[#111815]">
              {backupSchedule.remindersEnabled
                ? formatStamp(backupSchedule.nextBackupDueAt)
                : 'Reminders off'}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64736c]">Auto-save folder</p>
            <p className="mt-0.5 text-sm font-semibold text-[#111815]">
              {!folderApiSupported
                ? 'Browser downloads only'
                : backupSchedule.folderName
                  ? `${backupSchedule.folderName} (${
                      folderPermission === 'granted'
                        ? 'Ready'
                        : folderPermission === 'prompt'
                          ? 'Permission needed'
                          : 'Access denied'
                    })`
                  : 'Not selected'}
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[#eef2ef] pt-4">
          {folderApiSupported ? (
            <>
              <button
                type="button"
                onClick={onSelectBackupFolder}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3.5 py-2 text-xs font-semibold text-[#22302a] hover:bg-[#f2f5f3]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[#196144]" aria-hidden="true" />
                <span>
                  {backupSchedule.folderName ? 'Change backup folder' : 'Select backup folder'}
                </span>
              </button>
              {backupSchedule.folderName && folderPermission !== 'granted' && (
                <button
                  type="button"
                  onClick={onRegrantFolderPermission}
                  className="cursor-pointer rounded-lg border border-[#e7d6b1] bg-[#fffaf0] px-3.5 py-2 text-xs font-semibold text-[#5c4311] hover:bg-[#fcf3df]"
                >
                  Re-grant folder access
                </button>
              )}
              {backupSchedule.folderName && (
                <button
                  type="button"
                  onClick={onClearBackupFolder}
                  className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-3 py-2 text-xs font-medium text-[#5d6c65] hover:bg-[#f2f5f3]"
                >
                  Remove folder
                </button>
              )}
            </>
          ) : (
            <p className="text-xs text-[#64736c]">
              This browser does not support automatic folder saving. Backups will download as dated
              JSON files instead.
            </p>
          )}

          <label className="ml-auto inline-flex cursor-pointer items-center gap-2 text-xs text-[#3b4a44]">
            <input
              type="checkbox"
              checked={backupSchedule.remindersEnabled}
              onChange={(e) => onSetRemindersEnabled(e.target.checked)}
              className="h-4 w-4 accent-[#196144]"
            />
            <span>Weekly reminders</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#3b4a44]">
            <input
              type="checkbox"
              disabled={notificationPermission === 'unsupported'}
              checked={
                backupSchedule.browserNotificationsEnabled && notificationPermission === 'granted'
              }
              onChange={(e) => onToggleBrowserNotifications(e.target.checked)}
              className="h-4 w-4 accent-[#196144] disabled:opacity-50"
            />
            <Bell className="h-3.5 w-3.5 text-[#5d6c65]" aria-hidden="true" />
            <span>Browser notifications</span>
          </label>
        </div>

        <p className="mt-3 text-[11px] leading-relaxed text-[#64736c]">
          Recommended folder on your laptop: <strong>Documents/Rooh e Rawah/Backups</strong>. Every
          backup uses a unique dated filename and never overwrites older copies. Because this is a
          web app, automatic backups can only check and run while the browser app is open (not when
          Chrome is closed or the laptop is switched off). Financial backups are never emailed or
          uploaded to Drive.
        </p>

        {/* Recent Backup History */}
        <div className="mt-5 border-t border-[#eef2ef] pt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5d6c65]">
            Recent backup history
          </h3>
          {backupSchedule.history.length === 0 ? (
            <p className="mt-2 text-xs text-[#64736c]">
              No backups recorded on this device yet. Click <strong>Backup Now</strong> to create
              your first verified copy.
            </p>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead>
                  <tr className="border-b border-[#eef2ef] text-[#64736c]">
                    <th className="py-2 pr-3 font-medium">Date &amp; time</th>
                    <th className="py-2 pr-3 font-medium">Filename</th>
                    <th className="py-2 pr-3 font-medium">Type</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 font-medium">Destination</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f1f4f2]">
                  {backupSchedule.history.map((item) => (
                    <tr key={item.id} className="text-[#22302a]">
                      <td className="py-2 pr-3 font-mono whitespace-nowrap">
                        {formatStamp(item.timestamp)}
                      </td>
                      <td className="py-2 pr-3 font-mono break-all">{item.fileName}</td>
                      <td className="py-2 pr-3 capitalize">{item.type}</td>
                      <td className="py-2 pr-3">
                        <span
                          className={
                            item.status === 'completed'
                              ? 'font-semibold text-[#144d36]'
                              : 'font-semibold text-[#b91c1c]'
                          }
                        >
                          {item.status === 'completed' ? 'Completed' : 'Failed'}
                        </span>
                      </td>
                      <td className="py-2">
                        {item.destination}
                        {item.error ? (
                          <span className="block text-[11px] text-[#b91c1c]">{item.error}</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* JSON Backup Export/Import */}
        <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
          <h2 className="text-base font-semibold text-[#111815]">JSON Backups</h2>
          <p className="mt-1 text-sm text-[#5d6c65]">
            Download a complete copy (including Trash box) or import an exported JSON file. Merging
            adds/updates matching IDs safely; Full restore moves any extra records to Trash box first.
          </p>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />

          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onExportFullBackup}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
            >
              <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export full JSON</span>
            </button>

            <button
              type="button"
              disabled={isImporting}
              onClick={() => triggerFilePicker('merge')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-4 py-2 text-xs font-semibold text-[#22302a] hover:bg-[#f2f5f3] disabled:opacity-60"
            >
              <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isImporting && importMode === 'merge' ? 'Importing...' : 'Merge backup'}</span>
            </button>

            <button
              type="button"
              disabled={isImporting}
              onClick={() => setPendingRestoreConfirm((prev) => !prev)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#e6c9c5] bg-white px-4 py-2 text-xs font-semibold text-[#b91c1c] hover:bg-[#fdf2f2] disabled:opacity-60"
            >
              <span>Full restore</span>
            </button>

            <button
              type="button"
              onClick={onLoadDemoData}
              className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-4 py-2 text-xs font-medium text-[#4f5e58] hover:bg-[#f2f5f3]"
            >
              Load sample data
            </button>
          </div>

          {pendingRestoreConfirm && (
            <div className="mt-4 rounded-lg border border-[#f1c7c2] bg-[#fdf7f6] p-3.5 text-xs text-[#6c3c36]">
              <p className="font-semibold text-[#991b1b]">Confirm Full Restore</p>
              <p className="mt-1">
                Active customers, suppliers, and entries that are not in the backup file will be
                moved into Trash box first (so nothing is lost permanently).
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => triggerFilePicker('restore')}
                  className="cursor-pointer rounded-md bg-[#b91c1c] px-3 py-1.5 font-semibold text-white hover:bg-[#991b1b]"
                >
                  Choose backup file to restore
                </button>
                <button
                  type="button"
                  onClick={() => setPendingRestoreConfirm(false)}
                  className="cursor-pointer rounded-md border border-[#d4ddd8] bg-white px-3 py-1.5 font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {importError && (
            <p role="alert" className="mt-3 text-xs font-medium text-[#b91c1c]">
              {importError}
            </p>
          )}

          {importReport && (
            <div
              role="status"
              className={`mt-4 rounded-lg border p-3.5 text-xs ${
                importReport.failedRecords.length > 0 || importReport.skippedRecords.length > 0
                  ? 'border-[#e7d6b1] bg-[#fffaf0] text-[#5c4311]'
                  : 'border-[#c9dfd4] bg-[#f1f7f4] text-[#144d36]'
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                {importReport.failedRecords.length > 0 ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {importReport.mode === 'restore' ? 'Full restore' : 'Merge import'} report
                </span>
              </div>
              <p className="mt-1.5 leading-relaxed">
                Customers: +{importReport.customersAdded} new, {importReport.customersUpdated} updated
                {' · '}Suppliers: +{importReport.suppliersAdded} new, {importReport.suppliersUpdated} updated
                {' · '}Entries: +{importReport.entriesAdded} new, {importReport.entriesUpdated} updated
                {importReport.trashRestored > 0 ? ` · Trash items: +${importReport.trashRestored}` : ''}
                {importReport.movedToTrash > 0 ? ` · Moved to Trash: ${importReport.movedToTrash}` : ''}
              </p>

              {importReport.skippedRecords.length > 0 && (
                <div className="mt-2 border-t border-black/10 pt-2">
                  <p className="font-semibold">
                    Skipped invalid/duplicate records ({importReport.skippedRecords.length}):
                  </p>
                  <ul className="mt-1 max-h-32 list-disc space-y-0.5 overflow-y-auto pl-4">
                    {importReport.skippedRecords.slice(0, 50).map((msg, idx) => (
                      <li key={idx}>{msg}</li>
                    ))}
                    {importReport.skippedRecords.length > 50 && (
                      <li>...and {importReport.skippedRecords.length - 50} more</li>
                    )}
                  </ul>
                </div>
              )}

              {importReport.failedRecords.length > 0 && (
                <div className="mt-2 border-t border-black/10 pt-2 text-[#991b1b]">
                  <p className="font-semibold">
                    Failed records ({importReport.failedRecords.length}):
                  </p>
                  <ul className="mt-1 max-h-32 list-disc space-y-0.5 overflow-y-auto pl-4">
                    {importReport.failedRecords.slice(0, 50).map((msg, idx) => (
                      <li key={idx}>{msg}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Shop Profile Settings */}
        <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
          <h2 className="text-base font-semibold text-[#111815]">Shop Details</h2>
          <p className="mt-1 text-sm text-[#5d6c65]">
            Used on printed account statements and WhatsApp payment reminders.
          </p>

          <form onSubmit={handleProfileSubmit} className="mt-4 space-y-3.5">
            <div>
              <label htmlFor="shop-name" className="block text-xs font-medium text-[#3b4a44]">
                Shop name
              </label>
              <input
                id="shop-name"
                type="text"
                maxLength={LIMITS.shopName}
                value={draftShop}
                onChange={(e) => setDraftShop(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#d4ddd8] px-3 py-2 text-sm text-[#17211d] focus:border-[#196144] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="owner-phone" className="block text-xs font-medium text-[#3b4a44]">
                Shop phone (optional)
              </label>
              <input
                id="owner-phone"
                type="tel"
                maxLength={LIMITS.phone}
                value={draftPhone}
                onChange={(e) => setDraftPhone(e.target.value)}
                placeholder="0300-1234567"
                className="mt-1 w-full rounded-lg border border-[#d4ddd8] px-3 py-2 font-mono text-sm text-[#17211d] focus:border-[#196144] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              className="cursor-pointer rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
            >
              Save shop details
            </button>
          </form>
        </section>
      </div>

      {/* Offline Security: 4-digit PIN lock for the SAME Google account */}
      <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <div className="flex items-center gap-2 text-base font-semibold text-[#111815]">
              <Lock className="h-4 w-4 text-[#196144]" aria-hidden="true" />
              <span>Offline PIN Lock for This Device</span>
            </div>
            <p className="mt-1 text-sm text-[#5d6c65]">
              {pinEnabled
                ? `Enabled for ${userEmail || 'your Google account'}. When reopening without internet, your 4-digit PIN unlocks this exact same shop register.`
                : `Set a 4-digit PIN for ${userEmail || 'your Google account'} to securely unlock your saved shop records when internet is unavailable.`}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-[#64736c]">
              Your PIN is never saved in plain text (only a salted PBKDF2-SHA256 verifier). Repeated
              wrong tries trigger a short wait (up to 5 minutes). If you forget your PIN, connect to
              the internet and sign in with Google to reset it. Clearing browser data removes the PIN
              and local unsynced copies—your synced cloud records remain safe in Firestore.
            </p>
          </div>

          {canManagePin ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowPinForm((prev) => !prev);
                  setPinFeedback(null);
                }}
                className="cursor-pointer rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
              >
                {pinEnabled ? 'Change PIN' : 'Set 4-digit PIN'}
              </button>
              {pinEnabled && (
                <button
                  type="button"
                  disabled={savingPin}
                  onClick={() => void handleTurnOffPin()}
                  className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-3.5 py-2 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3] disabled:opacity-60"
                >
                  Turn off PIN
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <p className="rounded-lg border border-[#e7d6b1] bg-[#fffaf0] px-3 py-1.5 text-xs text-[#5c4311]">
                {!syncState.isOnline
                  ? 'You are offline — connect to the internet to set, change, or reset your PIN.'
                  : 'Sign in with Google to set, change, or reset your offline PIN.'}
              </p>
              {syncState.isOnline && (
                <button
                  type="button"
                  onClick={onSignInGoogle}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
                >
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign in with Google</span>
                </button>
              )}
            </div>
          )}
        </div>

        {showPinForm && canManagePin && (
          <form onSubmit={(e) => void handleSavePin(e)} className="mt-4 flex flex-wrap items-end gap-3 border-t border-[#eef2ef] pt-4">
            <div>
              <label htmlFor="new-offline-pin" className="block text-xs font-medium text-[#3b4a44]">
                New 4-digit PIN
              </label>
              <input
                id="new-offline-pin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={4}
                value={pinDraft}
                onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="••••"
                className="mt-1 w-32 rounded-lg border border-[#d4ddd8] px-3 py-2 text-center font-mono text-sm tracking-[0.4em] text-[#111815] focus:border-[#196144] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="confirm-offline-pin" className="block text-xs font-medium text-[#3b4a44]">
                Confirm PIN
              </label>
              <input
                id="confirm-offline-pin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={4}
                value={pinConfirm}
                onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="••••"
                className="mt-1 w-32 rounded-lg border border-[#d4ddd8] px-3 py-2 text-center font-mono text-sm tracking-[0.4em] text-[#111815] focus:border-[#196144] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={savingPin}
              className="cursor-pointer rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white hover:bg-[#144d36] disabled:opacity-60"
            >
              {savingPin ? 'Saving...' : 'Save PIN'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowPinForm(false);
                setPinDraft('');
                setPinConfirm('');
                setPinFeedback(null);
              }}
              className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-3.5 py-2 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
            >
              Cancel
            </button>
          </form>
        )}

        {pinFeedback && (
          <p
            role="status"
            className={`mt-3 text-xs font-medium ${
              pinFeedback.tone === 'ok' ? 'text-[#144d36]' : 'text-[#9f2719]'
            }`}
          >
            {pinFeedback.text}
          </p>
        )}
      </section>

      {/* Admin Password Lock (Step 1 device lock) */}
      <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <div className="flex items-center gap-2 text-base font-semibold text-[#111815]">
              <ShieldCheck className="h-4 w-4 text-[#196144]" aria-hidden="true" />
              <span>Admin Password Lock</span>
            </div>
            <p className="mt-1 text-sm text-[#5d6c65]">
              {hasAdminPassword
                ? 'Active on this device. Every new browser session opens with Step 1: Admin Login before showing Google Sign-In or offline access options.'
                : 'No Admin Password is set yet on this device. Set one to require Admin Login before access options appear.'}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-[#64736c]">
              This is an extra local device lock (stored only as a salted PBKDF2-SHA256 hash—never
              plaintext or hardcoded). It is not a replacement for Firebase Google Sign-In or
              Firestore Security Rules. Closing the browser tab or signing out clears the unlock
              session so Admin Login appears again on reopen.
            </p>
          </div>

          {canManageAdminPassword ? (
            <button
              type="button"
              onClick={() => {
                setShowAdminForm((prev) => !prev);
                setAdminFeedback(null);
              }}
              className="cursor-pointer rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
            >
              {hasAdminPassword ? 'Change Admin Password' : 'Set Admin Password'}
            </button>
          ) : (
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <p className="rounded-lg border border-[#e7d6b1] bg-[#fffaf0] px-3 py-1.5 text-xs text-[#5c4311]">
                {!syncState.isOnline
                  ? 'Connect online to change or reset the Admin Password.'
                  : 'Verify online with the authorized Google account to change the Admin Password.'}
              </p>
              {syncState.isOnline && (
                <button
                  type="button"
                  onClick={onSignInGoogle}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
                >
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign in with Google</span>
                </button>
              )}
            </div>
          )}
        </div>

        {showAdminForm && canManageAdminPassword && (
          <form
            onSubmit={(e) => void handleSaveAdminPassword(e)}
            className="mt-4 space-y-3.5 border-t border-[#eef2ef] pt-4"
          >
            {adminRecoveredViaGoogle && (
              <p className="rounded-lg border border-[#c9dfd4] bg-[#f1f7f4] px-3.5 py-2 text-xs text-[#144d36]">
                Owner verified online with Google. Set a new Admin Password below to replace the
                previous one.
              </p>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {hasAdminPassword && !adminResetViaGoogle && (
                <div>
                  <label
                    htmlFor="current-admin-password"
                    className="block text-xs font-medium text-[#3b4a44]"
                  >
                    Current Admin Password
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="current-admin-password"
                      type={adminShowCurrent ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={adminCurrentDraft}
                      onChange={(e) => setAdminCurrentDraft(e.target.value)}
                      placeholder="Current password"
                      className="w-full rounded-lg border border-[#d4ddd8] py-2 pl-3 pr-9 text-sm text-[#111815] focus:border-[#196144] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setAdminShowCurrent((prev) => !prev)}
                      aria-label={adminShowCurrent ? 'Hide current password' : 'Show current password'}
                      className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-[#64736c] hover:text-[#111815]"
                    >
                      {adminShowCurrent ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="new-admin-password"
                  className="block text-xs font-medium text-[#3b4a44]"
                >
                  New Admin Password
                </label>
                <div className="relative mt-1">
                  <input
                    id="new-admin-password"
                    type={adminShowNew ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={adminNewDraft}
                    onChange={(e) => setAdminNewDraft(e.target.value)}
                    placeholder={`At least ${ADMIN_PASSWORD_MIN_LENGTH} characters`}
                    className="w-full rounded-lg border border-[#d4ddd8] py-2 pl-3 pr-9 text-sm text-[#111815] focus:border-[#196144] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setAdminShowNew((prev) => !prev)}
                    aria-label={adminShowNew ? 'Hide new password' : 'Show new password'}
                    className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-[#64736c] hover:text-[#111815]"
                  >
                    {adminShowNew ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="confirm-admin-password"
                  className="block text-xs font-medium text-[#3b4a44]"
                >
                  Confirm New Password
                </label>
                <div className="relative mt-1">
                  <input
                    id="confirm-admin-password"
                    type={adminShowConfirm ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={adminConfirmDraft}
                    onChange={(e) => setAdminConfirmDraft(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full rounded-lg border border-[#d4ddd8] py-2 pl-3 pr-9 text-sm text-[#111815] focus:border-[#196144] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setAdminShowConfirm((prev) => !prev)}
                    aria-label={adminShowConfirm ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-[#64736c] hover:text-[#111815]"
                  >
                    {adminShowConfirm ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {hasAdminPassword && (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#4f5e58]">
                <input
                  type="checkbox"
                  checked={adminResetViaGoogle}
                  onChange={(e) => setAdminResetViaGoogle(e.target.checked)}
                  className="h-4 w-4 accent-[#196144]"
                />
                <span>
                  Forgot current password? Reset using my verified online Google owner session
                </span>
              </label>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={savingAdmin}
                className="cursor-pointer rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white hover:bg-[#144d36] disabled:opacity-60"
              >
                {savingAdmin ? 'Saving...' : 'Save Admin Password'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAdminForm(false);
                  setAdminCurrentDraft('');
                  setAdminNewDraft('');
                  setAdminConfirmDraft('');
                  setAdminFeedback(null);
                }}
                className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-3.5 py-2 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {adminFeedback && (
          <p
            role="status"
            className={`mt-3 text-xs font-medium ${
              adminFeedback.tone === 'ok' ? 'text-[#144d36]' : 'text-[#9f2719]'
            }`}
          >
            {adminFeedback.text}
          </p>
        )}
      </section>
    </div>
  );
};
