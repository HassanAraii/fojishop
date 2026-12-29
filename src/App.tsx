/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
import { AlertTriangle, Database, LogOut, RefreshCw, X } from 'lucide-react';
import { AdminLoginScreen } from './components/AdminLoginScreen';
import { BackupsSyncView } from './components/BackupsSyncView';
import { EntryModal } from './components/EntryModal';
import { PartyDetailView } from './components/PartyDetailView';
import { PartyListView } from './components/PartyListView';
import { PartyModal } from './components/PartyModal';
import { PinLockScreen } from './components/PinLockScreen';
import { PWAInstallButton } from './components/PWAInstallButton';
import { PWAUpdateBanner } from './components/PWAUpdateBanner';
import { TrashBoxView } from './components/TrashBoxView';
import { WelcomeScreen } from './components/WelcomeScreen';
import { useAdminLock } from './hooks/useAdminLock';
import { useKhataStore } from './hooks/useKhataStore';
import { useBackupManager } from './hooks/useBackupManager';
import { isAuthorizedOwnerEmail } from './lib/offlineAuth';
import { formatRemainingDuration } from './utils/backupScheduler';
import { buildExportFileName, downloadJsonFile } from './lib/localStore';
import type {
  Customer,
  EntryType,
  KhataBackup,
  LedgerEntry,
  PartyType,
  Supplier,
} from './types/khata';
import {
  buildSinglePartyBackup,
  calculateSummaryTotals,
  calculateTodayStats,
  formatPKR,
  parseBackupJsonDetailed,
} from './utils/khata';

type ViewMode = 'customers' | 'suppliers' | 'trash' | 'backups';

export default function App() {
  const store = useKhataStore();
  const adminLock = useAdminLock();
  const backupManager = useBackupManager({
    uid: store.activeUid,
    dataReady: store.dataReady,
    shopName: store.shopName,
    ownerPhone: store.ownerPhone,
    customers: store.customers,
    suppliers: store.suppliers,
    entries: store.entries,
    expenses: store.expenses,
    trash: store.trash,
    notify: store.notify,
  });
  const [view, setView] = useState<ViewMode>('customers');
  const [previousView, setPreviousView] = useState<'customers' | 'suppliers' | 'backups'>('customers');
  const [selectedParty, setSelectedParty] = useState<{
    partyType: PartyType;
    partyId: string;
  } | null>(null);

  const [partyModal, setPartyModal] = useState<{
    open: boolean;
    partyType: PartyType;
    editing: Customer | Supplier | null;
  }>({ open: false, partyType: 'customer', editing: null });

  const [entryModal, setEntryModal] = useState<{
    open: boolean;
    partyType: PartyType;
    partyId: string;
    partyName: string;
    defaultEntryType: EntryType;
    editing: LedgerEntry | null;
  }>({
    open: false,
    partyType: 'customer',
    partyId: '',
    partyName: '',
    defaultEntryType: 'udhaar',
    editing: null,
  });

  const [confirmHeaderSignOut, setConfirmHeaderSignOut] = useState(false);
  const [offlineMethodChosen, setOfflineMethodChosen] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem('rooh_e_rawah_offline_chosen_v1') === '1';
    } catch {
      return false;
    }
  });

  const setOfflineMethodChosenSafe = (chosen: boolean) => {
    setOfflineMethodChosen(chosen);
    try {
      if (chosen) {
        window.sessionStorage.setItem('rooh_e_rawah_offline_chosen_v1', '1');
      } else {
        window.sessionStorage.removeItem('rooh_e_rawah_offline_chosen_v1');
      }
    } catch {
      // Ignore restricted sessionStorage environments
    }
  };

  const canManageAdminPassword = Boolean(
    store.user && store.syncState.isOnline && isAuthorizedOwnerEmail(store.user.email)
  );

  const handleLockAdmin = () => {
    setOfflineMethodChosenSafe(false);
    adminLock.lockAdminSession();
  };

  const handleFullSignOut = async () => {
    setOfflineMethodChosenSafe(false);
    adminLock.lockAdminSession();
    setSelectedParty(null);
    setView('customers');
    await store.handleSignOut();
  };

  const handleRecoverAdminWithGoogle = async () => {
    const ok = await store.handleSignInGoogle();
    if (ok) {
      adminLock.unlockAfterVerifiedGoogle();
      setView('backups');
      store.notify(
        'Google owner verified. Set a new Admin Password inside Backup & Sync.',
        'success'
      );
    }
  };

  return (
    <>
      {(() => {
        if (!store.authReady || !adminLock.adminReady) {
          return (
            <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-[#f7f9f8] px-6 text-center">
              <span className="text-xl font-bold tracking-tight text-[#111815]">
                Rooh e <span className="text-[#196144]">Rawah</span>
              </span>
              <p className="text-sm text-[#5d6c65]">Loading your khata...</p>
            </div>
          );
        }

        // Step 1: Admin Login before showing any access method or dashboard
        if (!adminLock.adminUnlocked) {
          return (
            <AdminLoginScreen
              hasPasswordSet={adminLock.hasPasswordSet}
              lockoutUntilMs={adminLock.lockoutUntilMs}
              isOnline={store.syncState.isOnline}
              authError={store.authError}
              onLogin={adminLock.loginWithPassword}
              onSetupPassword={adminLock.setupInitialPassword}
              onRecoverWithGoogle={() => void handleRecoverAdminWithGoogle()}
            />
          );
        }

        // Step 2: Choose Access Method (Google Sign-In or Unlock Offline)
        if (!store.activeUid || (!store.user && !offlineMethodChosen)) {
          return (
            <WelcomeScreen
              isOnline={store.syncState.isOnline}
              authError={store.authError}
              authorizedOfflineProfile={store.authorizedOfflineProfile}
              signedOutOfflineNotice={store.signedOutOfflineNotice}
              onSignInGoogle={() => {
                if (!store.syncState.isOnline && store.authorizedOfflineProfile) {
                  setOfflineMethodChosenSafe(true);
                }
                void store.handleSignInGoogle();
              }}
              onContinueOffline={() => {
                setOfflineMethodChosenSafe(true);
                void store.handleContinueOfflineAuthorized();
              }}
              onLockAdmin={handleLockAdmin}
            />
          );
        }

        // Offline PIN unlock for the authorized owner's saved register
        if (store.pinLocked && store.offlineProfile) {
          return (
            <PinLockScreen
              email={store.offlineProfile.email}
              lockoutUntilMs={store.offlineProfile.lockoutUntilMs}
              isOnline={store.syncState.isOnline}
              onUnlock={store.unlockWithPin}
              onSignInGoogle={() => void store.handleSignInGoogle()}
              onSignOut={() => void handleFullSignOut()}
            />
          );
        }

  const handleSelectTab = (next: ViewMode) => {
    if (next === 'trash' && (view === 'customers' || view === 'suppliers' || view === 'backups')) {
      setPreviousView(view);
    }
    setView(next);
    setSelectedParty(null);
  };

  const backLabelMap: Record<'customers' | 'suppliers' | 'backups', string> = {
    customers: 'Back to customers',
    suppliers: 'Back to suppliers',
    backups: 'Back to backup & sync',
  };

  const handleSelectParty = (partyType: PartyType, partyId: string) => {
    setSelectedParty({ partyType, partyId });
    setView(partyType === 'customer' ? 'customers' : 'suppliers');
  };

  const handleExportFullBackup = () => {
    void backupManager.runManualBackup();
  };

  const handleImportFile = async (file: File, mode: 'merge' | 'restore') => {
    const text = await file.text();
    const existingCustIds = new Set(store.customers.map((c) => c.id));
    const existingSuppIds = new Set(store.suppliers.map((s) => s.id));
    const parsed = parseBackupJsonDetailed(
      text,
      store.activeUid || '',
      existingCustIds,
      existingSuppIds
    );
    return store.importBackupData(parsed.backup, {
      mode,
      skippedRecords: parsed.skippedRecords,
    });
  };

  const summary = calculateSummaryTotals(
    store.customers,
    store.suppliers,
    store.entries
  );
  const todayStats = calculateTodayStats(store.entries);

  const activeCustomer =
    selectedParty?.partyType === 'customer'
      ? store.customers.find((c) => c.id === selectedParty.partyId) || null
      : null;
  const activeSupplier =
    selectedParty?.partyType === 'supplier'
      ? store.suppliers.find((s) => s.id === selectedParty.partyId) || null
      : null;
  const activePartyRecord = activeCustomer || activeSupplier;

  const isSyncBusy = store.syncState.isSyncing || store.syncState.hasPendingWrites;
  const hasUnsyncedChanges =
    store.syncState.hasPendingWrites || store.syncState.pendingLocalCount > 0;
  const statusWord = !store.syncState.isOnline
    ? 'Offline — Saved locally'
    : store.reauthRequired
      ? 'Sign in required — local copy safe'
      : store.user
        ? store.syncState.syncError
          ? 'Error — Synchronization failed; local copy preserved'
          : store.syncState.isSyncing
            ? 'Syncing — Uploading or downloading'
            : hasUnsyncedChanges || store.syncState.syncPhase === 'pending'
              ? 'Pending — Waiting for internet synchronization'
              : 'Synced — Confirmed by Firestore'
        : 'Offline — Saved locally';

  return (
    <div className="flex min-h-dvh flex-col bg-[#f7f9f8] text-[#17211d]">
      {/* Exact Header matching screenshot (Cashbook tab removed!) */}
      <header className="no-print sticky top-0 z-20 border-b border-[#e4e9e6] bg-white">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={() => handleSelectTab('customers')}
            className="cursor-pointer text-lg font-bold tracking-tight text-[#111815] whitespace-nowrap shrink-0"
          >
            Rooh e <span className="text-[#196144]">Rawah</span>
          </button>

          {/* Center nav: ONLY Customers & Suppliers (Cashbook removed as requested) */}
          <nav aria-label="Primary navigation" className="hidden items-center gap-7 sm:flex">
            {(
              [
                { id: 'customers', label: 'Customers' },
                { id: 'suppliers', label: 'Suppliers' },
              ] as const
            ).map((tab) => {
              const active = view === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleSelectTab(tab.id)}
                  className={`cursor-pointer border-b-2 px-1 py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-[#196144] text-[#196144]'
                      : 'border-transparent text-[#5a6963] hover:text-[#111815]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Right action buttons: auto-sync indicator (only when online) | Backup | Sign out */}
          <div className="flex shrink-0 items-center gap-2">
            {store.user && store.syncState.isOnline && (isSyncBusy || store.syncState.syncError) && (
              <button
                type="button"
                onClick={() => void store.handleManualSync()}
                aria-label={store.syncState.syncError ? 'Retry sync' : 'Syncing'}
                title={store.syncState.syncError ? 'Retry sync' : 'Automatic sync in progress'}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#22302a] transition-colors hover:bg-[#f2f5f3] whitespace-nowrap shrink-0 sm:px-3"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isSyncBusy ? 'animate-spin text-[#196144]' : 'text-[#b91c1c]'}`}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">
                  {store.syncState.syncError ? 'Retry' : 'Syncing'}
                </span>
              </button>
            )}

            <PWAInstallButton compact />

            <button
              type="button"
              onClick={() => handleSelectTab('backups')}
              aria-label="Backup"
              title="Backup"
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 sm:px-3 ${
                view === 'backups'
                  ? 'border-[#196144] bg-[#edf4f0] text-[#196144]'
                  : 'border-[#d4ddd8] bg-white text-[#22302a] hover:bg-[#f2f5f3]'
              }`}
            >
              <Database className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Backup</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (hasUnsyncedChanges) {
                  setConfirmHeaderSignOut(true);
                } else {
                  void handleFullSignOut();
                }
              }}
              aria-label="Sign out"
              title="Sign out"
              className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-[#d4ddd8] bg-white p-1.5 text-[#3b4a44] transition-colors hover:bg-[#f2f5f3]"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Mobile sub-nav strip (ONLY Customers & Suppliers) */}
        <div className="flex items-center justify-center gap-6 border-t border-[#eef2ef] px-4 py-1.5 sm:hidden">
          {(
            [
              { id: 'customers', label: 'Customers' },
              { id: 'suppliers', label: 'Suppliers' },
            ] as const
          ).map((tab) => {
            const active = view === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectTab(tab.id)}
                className={`cursor-pointer border-b-2 px-2 py-1 text-xs font-medium ${
                  active
                    ? 'border-[#196144] text-[#196144]'
                    : 'border-transparent text-[#5a6963]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Content Container */}
      <main className="mx-auto w-full max-w-5xl flex-1 space-y-5 px-4 py-6 sm:px-6">
        {confirmHeaderSignOut && (
          <div
            role="alert"
            className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e7d6b1] bg-[#fffaf0] px-4 py-2.5 text-xs text-[#5c4311]"
          >
            <span>
              You have unsynced changes. Signing out keeps local and cloud records safe, but locks
              offline access until you sign in with Google again.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmHeaderSignOut(false);
                  void handleFullSignOut();
                }}
                className="cursor-pointer rounded-md bg-[#b45309] px-2.5 py-1 font-semibold text-white hover:bg-[#92400e]"
              >
                Sign out
              </button>
              <button
                type="button"
                onClick={() => setConfirmHeaderSignOut(false)}
                className="cursor-pointer rounded-md border border-[#d4ddd8] bg-white px-2.5 py-1 font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        {store.user &&
          store.syncState.isOnline &&
          store.syncState.isSyncing &&
          store.syncState.initialDownloadComplete === false && (
            <div
              role="status"
              className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#c9dfd4] bg-[#f1f7f4] px-4 py-2.5 text-xs text-[#144d36]"
            >
              <span>
                {store.syncState.downloadProgressLabel ||
                  'Downloading your complete shop history to this device for offline use...'}{' '}
                Stay online until this finishes.
              </span>
            </div>
          )}
        {(store.reauthRequired || (store.offlineSessionActive && store.syncState.isOnline)) && (
          <div
            role="alert"
            className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e7d6b1] bg-[#fffaf0] px-4 py-2.5 text-xs text-[#5c4311]"
          >
            <span>
              {store.reauthRequired
                ? 'Your Google session expired or was revoked. Sign in again to resume syncing—your local records are safe.'
                : 'Internet is back. Sign in with Google to automatically upload your saved offline changes.'}
            </span>
            <button
              type="button"
              onClick={() => void store.handleSignInGoogle()}
              className="cursor-pointer rounded-md bg-[#196144] px-2.5 py-1 font-semibold text-white hover:bg-[#144d36]"
            >
              Sign in with Google
            </button>
          </div>
        )}
        {(store.syncState.syncError || store.conflicts.length > 0) && !store.reauthRequired && (
          <div
            role="alert"
            className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#f1c7c2] bg-[#fdf7f6] px-4 py-2.5 text-xs text-[#991b1b]"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {store.conflicts.length > 0
                  ? `${store.conflicts.length} edit conflict${store.conflicts.length === 1 ? '' : 's'} need your choice before saving.`
                  : store.syncState.syncError}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {store.conflicts.length > 0 ? (
                <button
                  type="button"
                  onClick={() => handleSelectTab('backups')}
                  className="cursor-pointer rounded-md bg-[#b91c1c] px-2.5 py-1 font-semibold text-white hover:bg-[#991b1b]"
                >
                  Resolve in Backup
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void store.handleManualSync()}
                  className="cursor-pointer rounded-md border border-[#e6c9c5] bg-white px-2.5 py-1 font-semibold text-[#991b1b] hover:bg-[#fdf2f2]"
                >
                  Retry sync
                </button>
              )}
            </div>
          </div>
        )}
        {store.dataReady &&
          view !== 'backups' &&
          backupManager.scheduleState.remindersEnabled &&
          (backupManager.evaluation.status === 'due' ||
            backupManager.evaluation.status === 'overdue') && (
            <div
              role="status"
              className={`no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
                backupManager.evaluation.status === 'overdue'
                  ? 'border-[#f1c7c2] bg-[#fdf7f6] text-[#991b1b]'
                  : 'border-[#e7d6b1] bg-[#fffaf0] text-[#5c4311]'
              }`}
            >
              <span>
                <strong>
                  {backupManager.evaluation.status === 'overdue'
                    ? 'Weekly backup is overdue.'
                    : 'Your weekly shop backup is due.'}
                </strong>{' '}
                {backupManager.evaluation.status === 'due'
                  ? `${formatRemainingDuration(backupManager.evaluation.graceRemainingMs)} left to export manually before automatic backup.`
                  : 'Save a local JSON copy now to protect your ledger.'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={backupManager.isBackingUp}
                  onClick={() => void backupManager.runManualBackup()}
                  className="cursor-pointer rounded-md bg-[#196144] px-2.5 py-1 font-semibold text-white hover:bg-[#144d36] disabled:opacity-60"
                >
                  {backupManager.isBackingUp ? 'Backing up...' : 'Backup Now'}
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectTab('backups')}
                  className="cursor-pointer rounded-md border border-[#d4ddd8] bg-white px-2.5 py-1 font-medium text-[#22302a] hover:bg-[#f2f5f3]"
                >
                  Backup settings
                </button>
              </div>
            </div>
          )}
        {/* KPI Cards: 3 on list views; 2 inside customer account; 1 inside supplier account */}
        {(() => {
          const viewingCustomerDetail = Boolean(selectedParty?.partyType === 'customer' && activePartyRecord);
          const viewingSupplierDetail = Boolean(selectedParty?.partyType === 'supplier' && activePartyRecord);
          const showCustomerCards = !viewingSupplierDetail;
          const showSupplierCards = !viewingCustomerDetail;
          const gridCols = viewingSupplierDetail
            ? 'grid-cols-1'
            : viewingCustomerDetail
              ? 'grid-cols-2'
              : 'grid-cols-1 sm:grid-cols-3';
          return (
            <section
              aria-label="Daily totals"
              className={`no-print grid gap-3.5 ${gridCols}`}
            >
              {showCustomerCards && (
                <button
                  type="button"
                  onClick={() => handleSelectTab('customers')}
                  className="cursor-pointer rounded-xl border border-[#e3e8e5] bg-white px-5 py-4 text-left transition-colors hover:border-[#c9d6cf]"
                >
                  <p className="text-xs font-medium text-[#5d6c65]">Customer se lena</p>
                  <p className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#196144]">
                    {formatPKR(summary.totalReceivable)}
                  </p>
                </button>
              )}

              {showSupplierCards && (
                <button
                  type="button"
                  onClick={() => handleSelectTab('suppliers')}
                  className="cursor-pointer rounded-xl border border-[#e3e8e5] bg-white px-5 py-4 text-left transition-colors hover:border-[#e6c9c5]"
                >
                  <p className="text-xs font-medium text-[#5d6c65]">Supplier ko dena</p>
                  <p className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#b91c1c]">
                    {formatPKR(summary.totalPayable)}
                  </p>
                </button>
              )}

              {showCustomerCards && (
                <div className="rounded-xl border border-[#e3e8e5] bg-white px-5 py-4">
                  <p className="text-xs font-medium text-[#5d6c65]">Aaj received</p>
                  <p className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#196144]">
                    {formatPKR(todayStats.todayReceived)}
                  </p>
                </div>
              )}
            </section>
          );
        })()}

        {/* Active View Card */}
        {!store.dataReady ? (
          <div className="h-64 animate-pulse rounded-xl border border-[#e3e8e5] bg-white" />
        ) : selectedParty && activePartyRecord ? (
          <PartyDetailView
            uid={store.user?.uid ?? store.activeUid ?? null}
            isCloudOnline={Boolean(store.user && store.syncState.isOnline)}
            shopName={store.shopName}
            partyType={selectedParty.partyType}
            party={activePartyRecord}
            entries={store.entries}
            onBack={() => setSelectedParty(null)}
            onAddEntry={(defaultType) =>
              setEntryModal({
                open: true,
                partyType: selectedParty.partyType,
                partyId: activePartyRecord.id,
                partyName: activePartyRecord.name,
                defaultEntryType: defaultType,
                editing: null,
              })
            }
            onEditEntry={(entry) =>
              setEntryModal({
                open: true,
                partyType: entry.partyType,
                partyId: entry.partyId,
                partyName: activePartyRecord.name,
                defaultEntryType: entry.entryType,
                editing: entry,
              })
            }
            onDeleteEntry={store.deleteEntry}
            onEditParty={() =>
              setPartyModal({
                open: true,
                partyType: selectedParty.partyType,
                editing: activePartyRecord,
              })
            }
            onToggleInactive={() => {
              if (selectedParty.partyType === 'customer') {
                store.toggleCustomerInactive(activePartyRecord as Customer);
              } else {
                store.saveSupplier({
                  ...(activePartyRecord as Supplier),
                  isInactive: !activePartyRecord.isInactive,
                });
              }
            }}
            onDeleteParty={() => {
              if (selectedParty.partyType === 'customer') {
                store.deleteCustomer(activePartyRecord.id);
              } else {
                store.deleteSupplier(activePartyRecord.id);
              }
            }}
            onExportSingleBackup={() => {
              const payload = buildSinglePartyBackup({
                shopName: store.shopName,
                partyType: selectedParty.partyType,
                party: activePartyRecord,
                entries: store.entries,
              });
              downloadJsonFile(payload, buildExportFileName(activePartyRecord.name));
              store.notify(`Exported backup for ${activePartyRecord.name}.`, 'success');
            }}
            onMergeCloudRecords={store.mergeCloudRecords}
          />
        ) : view === 'customers' ? (
          <PartyListView
            uid={store.user?.uid ?? store.activeUid ?? null}
            isCloudOnline={Boolean(store.user && store.syncState.isOnline)}
            partyType="customer"
            customers={store.customers}
            suppliers={store.suppliers}
            entries={store.entries}
            trashCount={store.trash.length}
            onAddParty={() =>
              setPartyModal({ open: true, partyType: 'customer', editing: null })
            }
            onOpenTrash={() => handleSelectTab('trash')}
            onSelectParty={(id) => setSelectedParty({ partyType: 'customer', partyId: id })}
            onSelectTransactionParty={(pType, pId) => handleSelectParty(pType, pId)}
            onMergeCloudRecords={store.mergeCloudRecords}
            cloudTotalCount={store.syncState.cloudCustomerCount ?? null}
            pendingCount={store.syncState.pendingLocalCount}
          />
        ) : view === 'suppliers' ? (
          <PartyListView
            uid={store.user?.uid ?? store.activeUid ?? null}
            isCloudOnline={Boolean(store.user && store.syncState.isOnline)}
            partyType="supplier"
            customers={store.customers}
            suppliers={store.suppliers}
            entries={store.entries}
            trashCount={store.trash.length}
            onAddParty={() =>
              setPartyModal({ open: true, partyType: 'supplier', editing: null })
            }
            onOpenTrash={() => handleSelectTab('trash')}
            onSelectParty={(id) => setSelectedParty({ partyType: 'supplier', partyId: id })}
            onSelectTransactionParty={(pType, pId) => handleSelectParty(pType, pId)}
            onMergeCloudRecords={store.mergeCloudRecords}
            cloudTotalCount={store.syncState.cloudSupplierCount ?? null}
            pendingCount={store.syncState.pendingLocalCount}
          />
        ) : view === 'trash' ? (
          <TrashBoxView
            items={store.trash}
            onBack={() => handleSelectTab(previousView)}
            backLabel={backLabelMap[previousView]}
            onRestore={(id) => void store.restoreTrashItem(id)}
            onDeletePermanent={store.deleteTrashItemPermanently}
            onEmptyTrash={store.emptyTrash}
          />
        ) : (
          <BackupsSyncView
            shopName={store.shopName}
            ownerPhone={store.ownerPhone}
            userEmail={store.activeEmail}
            syncState={store.syncState}
            storageHealth={store.storageHealth}
            conflicts={store.conflicts}
            counts={{
              customers: store.customers.length,
              suppliers: store.suppliers.length,
              entries: store.entries.length,
              trash: store.trash.length,
            }}
            onSaveProfile={store.updateShopProfile}
            onSyncNow={() => void store.handleManualSync()}
            onForceFullResync={() => void store.forceFullResync()}
            lastSyncMode={store.lastSyncMode}
            onSignInGoogle={() => void store.handleSignInGoogle()}
            onSignOut={() => void handleFullSignOut()}
            pinEnabled={Boolean(store.offlineProfile?.pinEnabled)}
            canManagePin={Boolean(store.user && store.syncState.isOnline)}
            onEnableOrChangePin={store.enableOrChangePin}
            onDisablePin={store.disablePin}
            hasAdminPassword={adminLock.hasPasswordSet}
            canManageAdminPassword={canManageAdminPassword}
            adminRecoveredViaGoogle={adminLock.recoveredViaGoogle}
            onChangeAdminPassword={(params) =>
              adminLock.changeAdminPassword({
                ...params,
                isOnlineVerifiedOwner: canManageAdminPassword,
              })
            }
            onExportFullBackup={handleExportFullBackup}
            onImportFile={handleImportFile}
            onResolveConflict={store.resolveConflict}
            onLoadDemoData={() => void store.loadDemoData()}
            onOpenTrash={() => handleSelectTab('trash')}
            backupSchedule={backupManager.scheduleState}
            backupEvaluation={backupManager.evaluation}
            folderPermission={backupManager.folderPermission}
            folderApiSupported={backupManager.folderApiSupported}
            notificationPermission={backupManager.notificationPermission}
            isBackingUp={backupManager.isBackingUp}
            lastBackupAlert={backupManager.lastBackupAlert}
            onBackupNow={() => void backupManager.runManualBackup()}
            onSelectBackupFolder={() => void backupManager.selectBackupFolder()}
            onRegrantFolderPermission={() => void backupManager.regrantFolderPermission()}
            onClearBackupFolder={() => void backupManager.clearBackupFolder()}
            onSetRemindersEnabled={(enabled) => void backupManager.setRemindersEnabled(enabled)}
            onToggleBrowserNotifications={(enabled) =>
              void backupManager.toggleBrowserNotifications(enabled)
            }
          />
        )}
      </main>

      {/* Exact Footer matching screenshot */}
      <footer className="no-print border-t border-[#e4e9e6] bg-white">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-[#64736c] sm:px-6">
          <span>{store.shopName} · Dukaan ka khata</span>
          <span>
            {store.activeEmail || 'Signed in account'} · {statusWord}
          </span>
        </div>
      </footer>

      {/* Modals */}
      <PartyModal
        open={partyModal.open}
        partyType={partyModal.partyType}
        editing={partyModal.editing}
        onClose={() => setPartyModal((prev) => ({ ...prev, open: false, editing: null }))}
        onSaveCustomer={(data) => {
          const newId = store.saveCustomer(data);
          if (!data.id) {
            handleSelectParty('customer', newId);
          }
        }}
        onSaveSupplier={(data) => {
          const newId = store.saveSupplier(data);
          if (!data.id) {
            handleSelectParty('supplier', newId);
          }
        }}
      />

      <EntryModal
        open={entryModal.open}
        partyType={entryModal.partyType}
        partyId={entryModal.partyId}
        partyName={entryModal.partyName}
        defaultEntryType={entryModal.defaultEntryType}
        editing={entryModal.editing}
        onClose={() => setEntryModal((prev) => ({ ...prev, open: false, editing: null }))}
        onSave={store.saveEntry}
      />

      {/* Toast Notification */}
      {store.toast && (
        <div
          role="status"
          aria-live="polite"
          className="no-print fixed right-4 bottom-5 z-50 flex items-center gap-2.5 rounded-lg bg-[#17211d] px-4 py-2.5 text-xs font-medium text-white shadow-lg"
        >
          <span>{store.toast.message}</span>
          <button
            type="button"
            onClick={store.dismissToast}
            aria-label="Dismiss notification"
            className="cursor-pointer rounded p-0.5 text-white/75 hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
      </div>
        );
      })()}
      <PWAUpdateBanner
        isModalOpen={partyModal.open || entryModal.open}
        isBackingUp={backupManager.isBackingUp}
        isSyncing={store.syncState.isSyncing}
        hasPendingWrites={store.syncState.hasPendingWrites}
        pendingLocalCount={store.syncState.pendingLocalCount}
      />
    </>
  );
}
