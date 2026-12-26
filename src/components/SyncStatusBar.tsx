import React from 'react';
import { Cloud, CloudOff, HardDrive, RefreshCw } from 'lucide-react';
import type { SyncState } from '../types/khata';

interface SyncStatusBarProps {
  syncState: SyncState;
  onSyncNow: () => void;
}

export const SyncStatusBar: React.FC<SyncStatusBarProps> = ({ syncState, onSyncNow }) => {
  const { isOnline, mode, hasPendingWrites, isSyncing, pendingLocalCount, syncError } = syncState;

  let label = 'Synced to cloud';
  let toneClass = 'text-[#196144]';
  let Icon = Cloud;

  if (mode === 'local') {
    label = 'Offline on this device';
    toneClass = 'text-[#9a5700]';
    Icon = HardDrive;
  } else if (syncError) {
    label = 'Saved locally · retry sync';
    toneClass = 'text-[#b91c1c]';
    Icon = CloudOff;
  } else if (!isOnline) {
    label = hasPendingWrites
      ? 'Offline · saved locally, waiting for net'
      : 'Offline · local copy ready';
    toneClass = 'text-[#9a5700]';
    Icon = CloudOff;
  } else if (isSyncing || hasPendingWrites) {
    label = 'Syncing changes...';
    toneClass = 'text-[#196144]';
    Icon = RefreshCw;
  } else if (pendingLocalCount > 0) {
    label = `${pendingLocalCount} offline record${pendingLocalCount === 1 ? '' : 's'} queued`;
    toneClass = 'text-[#9a5700]';
    Icon = RefreshCw;
  }

  return (
    <button
      type="button"
      onClick={onSyncNow}
      title="Click to check sync status"
      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition-colors hover:bg-[#edf1ef] whitespace-nowrap shrink-0 ${toneClass}`}
    >
      <Icon
        className={`h-3.5 w-3.5 shrink-0 ${isSyncing || hasPendingWrites ? 'animate-spin' : ''}`}
        aria-hidden="true"
      />
      <span>{label}</span>
    </button>
  );
};
