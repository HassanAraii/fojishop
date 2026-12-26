import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  FileDown,
  FileUp,
  HardDrive,
  Lock,
  LogOut,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { StorageHealth } from '../lib/indexedDbStore';
import type { BackupImportReport, SyncConflict, SyncState } from '../types/khata';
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
  isLocalPasswordOffline?: boolean;
  onChangeOfflinePassword?: (
    currentPassword: string,
    newPassword: string
  ) => Promise<{ ok: boolean; error: string | null }>;
  onEnableOrChangePin: (pin: string) => Promise<{ ok: boolean; error: string | null }>;
  onDisablePin: () => Promise<{ ok: boolean; error: string | null }>;
  onExportFullBackup: () => void;
  onImportFile: (file: File, mode: 'merge' | 'restore') => Promise<BackupImportReport>;
  onResolveConflict: (conflictId: string, resolution: 'local' | 'cloud') => void;
  onLoadDemoData: () => void;
  onOpenTrash: () => void;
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
  isLocalPasswordOffline = false,
  onChangeOfflinePassword,
  onEnableOrChangePin,
  onDisablePin,
  onExportFullBackup,
  onImportFile,
  onResolveConflict,
  onLoadDemoData,
  onOpenTrash,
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
  const [showOfflinePwForm, setShowOfflinePwForm] = useState(false);
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwFeedback, setPwFeedback] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [savingPw, setSavingPw] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleChangeLocalPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onChangeOfflinePassword) return;
    setPwFeedback(null);
    if (!currentPw) {
      setPwFeedback({ text: 'Enter your current offline password.', tone: 'err' });
      return;
    }
    if (newPw.length < 4) {
      setPwFeedback({ text: 'New password must be at least 4 characters.', tone: 'err' });
      return;
    }
    if (newPw !== confirmPw) {
      setPwFeedback({ text: 'Both new password fields must match.', tone: 'err' });
      return;
    }
    setSavingPw(true);
    try {
      const res = await onChangeOfflinePassword(currentPw, newPw);
      if (res.ok) {
        setCurrentPw('');
        setNewPw('');
        setConfirmPw('');
        setShowOfflinePwForm(false);
        setPwFeedback({ text: 'Offline password updated.', tone: 'ok' });
      } else {
        setPwFeedback({ text: res.error || 'Could not update offline password.', tone: 'err' });
      }
    } finally {
      setSavingPw(false);
    }
  };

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

  const lastSyncLabel = syncState.lastSyncedAt
    ? new Date(syncState.lastSyncedAt).toLocaleString('en-PK', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Not synced yet';

  const connectionLabel = !syncState.isOnline
    ? 'Offline (saved locally)'
    : syncState.mode === 'local'
      ? 'Local device only'
      : syncState.syncError
        ? 'Sync error — local copy safe'
        : syncState.isSyncing || syncState.hasPendingWrites
          ? 'Syncing pending changes'
          : syncState.isFromCache
            ? 'Cached offline — waiting for server'
            : 'Synced with cloud';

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
                  ? `Cloud sync active (${userEmail || 'Google account'})`
                  : 'Offline-only mode on this device'}
              </span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-[#4f5e58]">
              {isLocalPasswordOffline
                ? 'Every customer, supplier, and saman entry saves locally to this device in IndexedDB, protected by your offline password and kept separate from Google account data. Sign in with Google to use cloud sync across devices, or export a JSON backup to move records.'
                : "Every customer, supplier, and saman entry saves automatically to this device's IndexedDB storage first. Keep working normally even without internet—when internet returns, pending changes upload automatically to your private cloud database."}
            </p>
            <p className="mt-2 text-xs text-[#64736c]">
              Last saved/synced: <span className="font-mono">{lastSyncLabel}</span> · Status:{' '}
              <strong>{connectionLabel}</strong>
              {syncState.mode === 'cloud' && lastSyncMode
                ? ` · Sync: ${
                    lastSyncMode === 'delta'
                      ? 'Incremental delta'
                      : lastSyncMode === 'full'
                        ? 'Full cursor sync'
                        : 'Local cache'
                  }`
                : ''}
            </p>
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
            <PWAInstallButton />
            {syncState.mode === 'cloud' ? (
              <>
                <button
                  type="button"
                  onClick={onSyncNow}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${syncState.isSyncing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Sync now</span>
                </button>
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
                <button
                  type="button"
                  onClick={onSignInGoogle}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
                >
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign in with Google to sync</span>
                </button>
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
            <p className="text-xs text-[#64736c]">Customers</p>
            <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#111815]">
              {counts.customers}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64736c]">Suppliers</p>
            <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#111815]">
              {counts.suppliers}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#64736c]">Ledger entries</p>
            <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[#111815]">
              {counts.entries}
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

      {/* Offline Security: Local Password (offline mode) OR Optional 4-digit PIN (Google accounts) */}
      {isLocalPasswordOffline ? (
        <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-xl">
              <div className="flex items-center gap-2 text-base font-semibold text-[#111815]">
                <Lock className="h-4 w-4 text-[#196144]" aria-hidden="true" />
                <span>Offline Password Protection</span>
              </div>
              <p className="mt-1 text-sm text-[#5d6c65]">
                Your local offline khata is protected by a password on this device and kept separate
                from any Google account data.
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64736c]">
                Only a salted PBKDF2-SHA256 hash is saved—never the plain password. Repeated wrong
                tries trigger a short wait (up to 5 minutes). Clearing browser data removes this
                password and unsynced local records.
              </p>
            </div>

            {onChangeOfflinePassword && (
              <button
                type="button"
                onClick={() => {
                  setShowOfflinePwForm((prev) => !prev);
                  setPwFeedback(null);
                }}
                className="cursor-pointer rounded-lg bg-[#196144] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#144d36]"
              >
                Change offline password
              </button>
            )}
          </div>

          {showOfflinePwForm && onChangeOfflinePassword && (
            <form
              onSubmit={(e) => void handleChangeLocalPassword(e)}
              className="mt-4 flex flex-wrap items-end gap-3 border-t border-[#eef2ef] pt-4"
            >
              <div>
                <label htmlFor="curr-offline-pw" className="block text-xs font-medium text-[#3b4a44]">
                  Current password
                </label>
                <input
                  id="curr-offline-pw"
                  type="password"
                  value={currentPw}
                  onChange={(e) => setCurrentPw(e.target.value)}
                  className="mt-1 w-40 rounded-lg border border-[#d4ddd8] px-3 py-2 text-sm text-[#111815] focus:border-[#196144] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="new-offline-pw" className="block text-xs font-medium text-[#3b4a44]">
                  New password
                </label>
                <input
                  id="new-offline-pw"
                  type="password"
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  className="mt-1 w-40 rounded-lg border border-[#d4ddd8] px-3 py-2 text-sm text-[#111815] focus:border-[#196144] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="confirm-offline-pw" className="block text-xs font-medium text-[#3b4a44]">
                  Confirm new password
                </label>
                <input
                  id="confirm-offline-pw"
                  type="password"
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  className="mt-1 w-40 rounded-lg border border-[#d4ddd8] px-3 py-2 text-sm text-[#111815] focus:border-[#196144] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={savingPw}
                className="cursor-pointer rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white hover:bg-[#144d36] disabled:opacity-60"
              >
                {savingPw ? 'Saving...' : 'Update password'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowOfflinePwForm(false);
                  setCurrentPw('');
                  setNewPw('');
                  setConfirmPw('');
                  setPwFeedback(null);
                }}
                className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-3.5 py-2 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
              >
                Cancel
              </button>
            </form>
          )}

          {pwFeedback && (
            <p
              role="status"
              className={`mt-3 text-xs font-medium ${
                pwFeedback.tone === 'ok' ? 'text-[#144d36]' : 'text-[#9f2719]'
              }`}
            >
              {pwFeedback.text}
            </p>
          )}
        </section>
      ) : (
        <section className="rounded-xl border border-[#e3e8e5] bg-white p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-xl">
              <div className="flex items-center gap-2 text-base font-semibold text-[#111815]">
                <Lock className="h-4 w-4 text-[#196144]" aria-hidden="true" />
                <span>Offline App PIN Lock (Optional)</span>
              </div>
              <p className="mt-1 text-sm text-[#5d6c65]">
                {pinEnabled
                  ? 'Enabled for this device. When reopening without internet, a 4-digit PIN is required before viewing saved records.'
                  : 'Add an optional 4-digit PIN to protect your saved khata on this device when opening the app offline.'}
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64736c]">
                Your PIN is never saved in plain text (only a salted PBKDF2-SHA256 verifier). Repeated
                wrong tries trigger a short wait (up to 5 minutes). If you forget your PIN, connect to
                the internet and sign in with Google to reset it. Clearing browser data removes the PIN
                and local unsynced copies—your synced cloud records remain safe in your Google account.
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
              <p className="rounded-lg border border-[#e7d6b1] bg-[#fffaf0] px-3 py-1.5 text-xs text-[#5c4311]">
                Sign in with Google while online to set, change, or reset your PIN.
              </p>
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
      )}
    </div>
  );
};
