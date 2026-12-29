import type { PendingSyncCollection, PendingSyncItem, SyncPhase } from '../types/khata';

export function buildPendingItemId(
  ownerId: string,
  collection: PendingSyncCollection,
  recordId: string
): string {
  return `${ownerId}:${collection}:${recordId}`;
}

/**
 * Coalesces a pending local mutation into the queue without creating duplicate records.
 * - create + update => stays 'create' with the latest payload
 * - create + delete => removed completely (never existed in cloud)
 * - update + delete => becomes 'delete'
 */
export function mergePendingQueueItem(
  existing: PendingSyncItem | undefined,
  next: Omit<PendingSyncItem, 'id' | 'attempts' | 'lastError' | 'createdAtMs' | 'updatedAtMs'>,
  nowMs: number = Date.now()
): { action: 'put'; item: PendingSyncItem } | { action: 'delete'; id: string } {
  const id = buildPendingItemId(next.ownerId, next.collection, next.recordId);
  if (!existing) {
    return {
      action: 'put',
      item: {
        ...next,
        id,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        attempts: 0,
        lastError: null,
      },
    };
  }

  if (existing.operation === 'create' && next.operation === 'delete') {
    return { action: 'delete', id };
  }

  const operation =
    existing.operation === 'create' && next.operation === 'update'
      ? 'create'
      : next.operation;

  return {
    action: 'put',
    item: {
      ...existing,
      operation,
      payload: next.payload,
      updatedAtMs: nowMs,
      lastError: null,
    },
  };
}

/**
 * Orders pending uploads so parent accounts exist in Firestore before linked entries
 * (satisfying firestore.rules parentPartyExists checks) and deletes run last.
 */
export function sortPendingItemsForUpload(items: PendingSyncItem[]): PendingSyncItem[] {
  const weight = (item: PendingSyncItem): number => {
    if (item.operation === 'delete') {
      if (item.collection === 'entries') return 50;
      if (item.collection === 'customers' || item.collection === 'suppliers') return 60;
      if (item.collection === 'trash') return 70;
      return 80;
    }
    if (item.collection === 'profile') return 5;
    if (item.collection === 'customers' || item.collection === 'suppliers') return 10;
    if (item.collection === 'expenses') return 15;
    if (item.collection === 'entries') return 20;
    if (item.collection === 'trash') return 30;
    return 40;
  };
  return [...items].sort((a, b) => {
    const dw = weight(a) - weight(b);
    if (dw !== 0) return dw;
    return a.createdAtMs - b.createdAtMs;
  });
}

/**
 * Applies pending local mutations on top of downloaded cloud records so an online refresh
 * NEVER overwrites an un-uploaded offline create/update/delete.
 */
export function overlayPendingOnRecords<T extends { id: string }>(
  cloudRecords: T[],
  pendingItems: PendingSyncItem[],
  collection: PendingSyncCollection,
  mapPayload: (id: string, payload: Record<string, unknown>, ownerId: string) => T
): T[] {
  const byId = new Map<string, T>();
  for (const r of cloudRecords) {
    byId.set(r.id, r);
  }
  for (const item of pendingItems) {
    if (item.collection !== collection) continue;
    if (item.operation === 'delete') {
      byId.delete(item.recordId);
    } else {
      byId.set(item.recordId, mapPayload(item.recordId, item.payload, item.ownerId));
    }
  }
  return Array.from(byId.values());
}

/**
 * Computes the accurate 5-state synchronization phase shown to the user.
 */
export function computeSyncPhase(params: {
  isOnline: boolean;
  isCloudMode: boolean;
  isSyncing: boolean;
  hasPendingWrites: boolean;
  pendingCount: number;
  syncError: string | null;
  hasConfirmedCloudSync: boolean;
}): SyncPhase {
  if (!params.isOnline || !params.isCloudMode) {
    return 'offline';
  }
  if (params.isSyncing) {
    return 'syncing';
  }
  if (params.syncError) {
    return 'error';
  }
  if (params.hasPendingWrites || params.pendingCount > 0) {
    return 'pending';
  }
  if (!params.hasConfirmedCloudSync) {
    return 'pending';
  }
  return 'synced';
}

export function getSyncPhaseLabel(phase: SyncPhase): string {
  switch (phase) {
    case 'offline':
      return 'Offline — Saved locally';
    case 'pending':
      return 'Pending — Waiting for internet synchronization';
    case 'syncing':
      return 'Syncing — Uploading or downloading';
    case 'synced':
      return 'Synced — Confirmed by Firestore';
    case 'error':
      return 'Error — Synchronization failed; local copy preserved';
  }
}

/**
 * Decides whether a full cloud snapshot is safe to replace the local mirror.
 * Never replaces a non-empty local mirror with an empty cache-only snapshot.
 */
export function shouldReplaceLocalWithCloud(params: {
  wasFull: boolean;
  anyFromCache: boolean;
  cloudCount: number;
  localCount: number;
}): boolean {
  if (!params.wasFull) return false;
  if (params.anyFromCache) return false;
  if (params.cloudCount === 0 && params.localCount > 0) return false;
  return true;
}
