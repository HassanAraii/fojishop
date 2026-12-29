export interface UpdateSafetyInput {
  isModalOpen: boolean;
  isBackingUp: boolean;
  isSyncing: boolean;
  hasPendingWrites: boolean;
  pendingLocalCount: number;
}

export interface UpdateSafetyResult {
  canRefreshNow: boolean;
  message: string;
}

export function evaluateUpdateSafety(input: UpdateSafetyInput): UpdateSafetyResult {
  if (input.isModalOpen) {
    return {
      canRefreshNow: false,
      message: 'Finish and close your open entry before refreshing so nothing is interrupted.',
    };
  }
  if (input.isBackingUp) {
    return {
      canRefreshNow: false,
      message: 'Wait for the current backup to finish before refreshing.',
    };
  }
  if (input.isSyncing || input.hasPendingWrites) {
    return {
      canRefreshNow: false,
      message: 'Wait for the current sync to finish before refreshing. Your records stay safe.',
    };
  }
  if (input.pendingLocalCount > 0) {
    return {
      canRefreshNow: true,
      message:
        'Your pending offline changes are safely saved on this device and will sync automatically when online.',
    };
  }
  return {
    canRefreshNow: true,
    message: 'Refreshing loads the latest version without clearing your saved shop records or PIN.',
  };
}
