import type {
  BackupHistoryEntry,
  BackupScheduleEvaluation,
  BackupScheduleState,
  Customer,
  Expense,
  KhataBackup,
  LedgerEntry,
  Supplier,
  TrashItem,
} from '../types/khata';

export const WEEKLY_BACKUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const BACKUP_GRACE_PERIOD_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_BACKUP_HISTORY = 20;

export function createInitialBackupScheduleState(nowMs: number = Date.now()): BackupScheduleState {
  const anchorIso = new Date(nowMs).toISOString();
  const nextDueIso = new Date(nowMs + WEEKLY_BACKUP_INTERVAL_MS).toISOString();
  return {
    remindersEnabled: true,
    browserNotificationsEnabled: false,
    scheduleAnchorAt: anchorIso,
    lastSuccessfulBackupAt: null,
    nextBackupDueAt: nextDueIso,
    lastAutoAttemptForDueAt: null,
    folderName: null,
    history: [],
  };
}

/**
 * Formats a unique dated JSON backup filename matching:
 * Rooh-e-Rawah-2026-12-28-203000.json
 */
export function buildDatedBackupFileName(
  shopName: string = 'Rooh e Rawah',
  date: Date = new Date()
): string {
  const cleaned =
    shopName
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'Rooh-e-Rawah';
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${cleaned}-${y}-${m}-${d}-${hh}${mm}${ss}.json`;
}

/**
 * Ensures a backup filename never collides with an existing file in the folder.
 */
export function ensureUniqueBackupFileName(
  baseFileName: string,
  existingNames: Iterable<string>
): string {
  const taken = new Set<string>();
  for (const name of existingNames) taken.add(name.toLowerCase());
  if (!taken.has(baseFileName.toLowerCase())) return baseFileName;

  const dotIdx = baseFileName.lastIndexOf('.');
  const stem = dotIdx > 0 ? baseFileName.slice(0, dotIdx) : baseFileName;
  const ext = dotIdx > 0 ? baseFileName.slice(dotIdx) : '.json';
  let counter = 2;
  while (taken.has(`${stem}-${counter}${ext}`.toLowerCase())) {
    counter += 1;
  }
  return `${stem}-${counter}${ext}`;
}

/**
 * Evaluates whether the weekly backup is ok, due (24h grace period), or overdue.
 */
export function evaluateBackupSchedule(
  state: BackupScheduleState,
  nowMs: number = Date.now()
): BackupScheduleEvaluation {
  const parsedDue = Date.parse(state.nextBackupDueAt);
  const parsedAnchor = Date.parse(state.lastSuccessfulBackupAt || state.scheduleAnchorAt);
  const dueAtMs = Number.isFinite(parsedDue)
    ? parsedDue
    : (Number.isFinite(parsedAnchor) ? parsedAnchor : nowMs) + WEEKLY_BACKUP_INTERVAL_MS;
  const graceEndsAtMs = dueAtMs + BACKUP_GRACE_PERIOD_MS;

  if (!state.remindersEnabled) {
    return {
      status: 'disabled',
      dueAtMs,
      graceEndsAtMs,
      remainingUntilDueMs: Math.max(0, dueAtMs - nowMs),
      graceRemainingMs: 0,
      message: 'Weekly backup reminders are turned off.',
    };
  }

  if (nowMs < dueAtMs) {
    return {
      status: 'ok',
      dueAtMs,
      graceEndsAtMs,
      remainingUntilDueMs: dueAtMs - nowMs,
      graceRemainingMs: 0,
      message: 'Your backup schedule is up to date.',
    };
  }

  if (nowMs < graceEndsAtMs) {
    const graceRemainingMs = graceEndsAtMs - nowMs;
    return {
      status: 'due',
      dueAtMs,
      graceEndsAtMs,
      remainingUntilDueMs: 0,
      graceRemainingMs,
      message: 'Your weekly shop backup is due.',
    };
  }

  return {
    status: 'overdue',
    dueAtMs,
    graceEndsAtMs,
    remainingUntilDueMs: 0,
    graceRemainingMs: 0,
    message: 'Weekly backup is overdue — 24-hour grace period has ended.',
  };
}

/**
 * Determines whether an automatic backup attempt should run right now.
 * Runs at most once per due window, only when overdue and reminders are enabled.
 */
export function shouldAttemptAutomaticBackup(
  state: BackupScheduleState,
  nowMs: number = Date.now()
): boolean {
  const evaluation = evaluateBackupSchedule(state, nowMs);
  if (evaluation.status !== 'overdue') return false;
  const currentDueIso = state.nextBackupDueAt;
  if (state.lastAutoAttemptForDueAt === currentDueIso) return false;
  return true;
}

/**
 * Appends a backup attempt to history (metadata only — never stores financial payloads),
 * capped to MAX_BACKUP_HISTORY entries.
 */
export function appendBackupHistory(
  history: BackupHistoryEntry[],
  entry: BackupHistoryEntry,
  maxItems: number = MAX_BACKUP_HISTORY
): BackupHistoryEntry[] {
  return [entry, ...history].slice(0, maxItems);
}

/**
 * Records a verified successful backup (manual or automatic).
 * Always resets the next 7-day due date and cancels any pending automatic backup
 * for the current grace/overdue cycle.
 */
export function recordSuccessfulBackupState(
  state: BackupScheduleState,
  entry: BackupHistoryEntry,
  nowMs: number = Date.now()
): BackupScheduleState {
  const nowIso = new Date(nowMs).toISOString();
  const nextDueIso = new Date(nowMs + WEEKLY_BACKUP_INTERVAL_MS).toISOString();
  return {
    ...state,
    scheduleAnchorAt: nowIso,
    lastSuccessfulBackupAt: nowIso,
    nextBackupDueAt: nextDueIso,
    lastAutoAttemptForDueAt: null,
    history: appendBackupHistory(state.history, entry),
  };
}

/**
 * Records a failed backup attempt without advancing lastSuccessfulBackupAt
 * or clearing the overdue reminder.
 */
export function recordFailedBackupState(
  state: BackupScheduleState,
  entry: BackupHistoryEntry,
  markAutoAttempted: boolean = false
): BackupScheduleState {
  return {
    ...state,
    lastAutoAttemptForDueAt: markAutoAttempted
      ? state.nextBackupDueAt
      : state.lastAutoAttemptForDueAt,
    history: appendBackupHistory(state.history, entry),
  };
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    if (item && item.id) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

/**
 * Builds a complete, restore-compatible v1 KhataBackup containing every customer,
 * supplier, historical transaction, item line, expense, and trash item.
 * Never filters by search query or pagination view.
 */
export function buildCompleteKhataBackup(params: {
  shopName: string;
  ownerPhone: string;
  customers: Customer[];
  suppliers: Supplier[];
  entries: LedgerEntry[];
  expenses: Expense[];
  trash: TrashItem[];
  exportedAt?: string;
}): KhataBackup {
  return {
    version: 1,
    app: 'rooh-e-rawah-khata',
    exportedAt: params.exportedAt || new Date().toISOString(),
    shopName: params.shopName || 'Rooh e Rawah',
    ownerPhone: params.ownerPhone || '',
    customers: dedupeById(params.customers),
    suppliers: dedupeById(params.suppliers),
    entries: dedupeById(params.entries),
    expenses: dedupeById(params.expenses),
    trash: dedupeById(params.trash),
  };
}

export function formatRemainingDuration(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalMinutes = Math.ceil(clamped / 60_000);
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)} min`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}
