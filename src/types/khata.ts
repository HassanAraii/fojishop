export type PartyType = 'customer' | 'supplier';

export type EntryType = 'udhaar' | 'payment' | 'purchase';

export type ExpenseCategory =
  | 'Rent'
  | 'Electricity & Bills'
  | 'Staff'
  | 'Transport'
  | 'Tea & Food'
  | 'Maintenance'
  | 'Other';

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Rent',
  'Electricity & Bills',
  'Staff',
  'Transport',
  'Tea & Food',
  'Maintenance',
  'Other',
];

export interface SamanItem {
  name: string;
  qty: number;
  rate: number;
}

export interface ShopProfile {
  ownerId: string;
  shopName: string;
  ownerPhone?: string;
  email?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Customer {
  id: string;
  ownerId: string;
  name: string;
  phone: string;
  cnic: string;
  address: string;
  notes: string;
  isInactive: boolean;
  openingBalance?: number;
  version?: number;
  clientUpdatedAt?: number;
  createdAt?: string | unknown;
  updatedAt?: string | unknown;
}

export interface Supplier {
  id: string;
  ownerId: string;
  name: string;
  phone: string;
  company: string;
  notes: string;
  isInactive: boolean;
  openingBalance?: number;
  version?: number;
  clientUpdatedAt?: number;
  createdAt?: string | unknown;
  updatedAt?: string | unknown;
}

export interface LedgerEntry {
  id: string;
  ownerId: string;
  partyType: PartyType;
  partyId: string;
  entryType: EntryType;
  amount: number;
  items: SamanItem[];
  note: string;
  entryDate: string; // YYYY-MM-DD
  version?: number;
  clientUpdatedAt?: number;
  createdAt?: string | unknown;
  updatedAt?: string | unknown;
}

export interface Expense {
  id: string;
  ownerId: string;
  title: string;
  category: ExpenseCategory;
  amount: number;
  note: string;
  expenseDate: string; // YYYY-MM-DD
  version?: number;
  clientUpdatedAt?: number;
  createdAt?: string | unknown;
  updatedAt?: string | unknown;
}

export type TrashItemType = 'customer' | 'supplier' | 'entry' | 'expense';

export interface TrashItem {
  id: string;
  ownerId: string;
  itemType: TrashItemType;
  itemId: string;
  title: string;
  subtitle: string;
  amount: number;
  entryCount: number;
  deletedDate: string; // YYYY-MM-DD
  payloadJson: string;
  createdAt?: string | unknown;
  updatedAt?: string | unknown;
}

export interface KhataBackup {
  version: number;
  app: string;
  exportedAt: string;
  shopName: string;
  ownerPhone?: string;
  customers: Customer[];
  suppliers: Supplier[];
  entries: LedgerEntry[];
  expenses: Expense[];
  trash?: TrashItem[];
}

export interface SyncConflict {
  id: string;
  ownerId?: string;
  recordType: 'customer' | 'supplier' | 'entry' | 'expense';
  recordId: string;
  title: string;
  detectedAt: string;
  localSummary: string;
  cloudSummary: string;
  localPayload: Record<string, unknown>;
  cloudPayload: Record<string, unknown>;
}

export interface BackupImportReport {
  mode: 'merge' | 'restore';
  customersAdded: number;
  customersUpdated: number;
  suppliersAdded: number;
  suppliersUpdated: number;
  entriesAdded: number;
  entriesUpdated: number;
  expensesAdded: number;
  expensesUpdated: number;
  trashRestored: number;
  movedToTrash: number;
  skippedRecords: string[];
  failedRecords: string[];
}

export type SyncPhase = 'offline' | 'pending' | 'syncing' | 'synced' | 'error';

export type PendingSyncCollection = 'profile' | 'customers' | 'suppliers' | 'entries' | 'expenses' | 'trash';

export interface PendingSyncItem {
  /** Deterministic key: `${ownerId}:${collection}:${recordId}` so duplicate edits coalesce cleanly */
  id: string;
  ownerId: string;
  collection: PendingSyncCollection;
  recordId: string;
  operation: 'create' | 'update' | 'delete';
  payload: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
  attempts: number;
  lastError: string | null;
}

export interface SyncState {
  isOnline: boolean;
  mode: 'cloud' | 'local';
  hasPendingWrites: boolean;
  isFromCache: boolean;
  isSyncing: boolean;
  lastSyncedAt: string | null;
  lastDownloadAt?: string | null;
  lastUploadAt?: string | null;
  pendingLocalCount: number;
  syncError: string | null;
  conflictCount: number;
  syncPhase?: SyncPhase;
  cloudCustomerCount?: number | null;
  cloudSupplierCount?: number | null;
  cloudEntryCount?: number | null;
  localCustomerCount?: number;
  localSupplierCount?: number;
  localEntryCount?: number;
  initialDownloadComplete?: boolean;
  downloadProgressLabel?: string | null;
}

export type ActiveTab = 'overview' | 'customers' | 'suppliers' | 'expenses' | 'trash' | 'backups';

export type BackupTriggerType = 'manual' | 'automatic';
export type BackupEntryStatus = 'completed' | 'failed';
export type BackupScheduleStatus = 'disabled' | 'ok' | 'due' | 'overdue';
export type FolderPermissionState = 'unavailable' | 'unconfigured' | 'prompt' | 'granted' | 'denied';

export interface BackupHistoryEntry {
  id: string;
  timestamp: string;
  fileName: string;
  type: BackupTriggerType;
  status: BackupEntryStatus;
  destination: string;
  sizeBytes?: number;
  error?: string | null;
}

export interface BackupScheduleState {
  remindersEnabled: boolean;
  browserNotificationsEnabled: boolean;
  /** When the current schedule clock started (first install or last successful backup) */
  scheduleAnchorAt: string;
  lastSuccessfulBackupAt: string | null;
  nextBackupDueAt: string;
  /** Tracks which due timestamp already ran an automatic attempt so we never spam loops */
  lastAutoAttemptForDueAt: string | null;
  folderName: string | null;
  history: BackupHistoryEntry[];
}

export interface BackupScheduleEvaluation {
  status: BackupScheduleStatus;
  dueAtMs: number;
  graceEndsAtMs: number;
  remainingUntilDueMs: number;
  graceRemainingMs: number;
  message: string;
}

