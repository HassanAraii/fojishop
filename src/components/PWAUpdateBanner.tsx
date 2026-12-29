import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { evaluateUpdateSafety } from '../utils/pwaUpdateSafety';

const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

interface PWAUpdateBannerProps {
  isModalOpen: boolean;
  isBackingUp: boolean;
  isSyncing: boolean;
  hasPendingWrites: boolean;
  pendingLocalCount: number;
}

export const PWAUpdateBanner: React.FC<PWAUpdateBannerProps> = ({
  isModalOpen,
  isBackingUp,
  isSyncing,
  hasPendingWrites,
  pendingLocalCount,
}) => {
  const [dismissed, setDismissed] = useState(false);
  const [updating, setUpdating] = useState(false);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      registrationRef.current = registration ?? null;
    },
    onRegisterError(err) {
      console.warn('Service worker registration warning:', err);
    },
  });

  useEffect(() => {
    const checkForUpdates = () => {
      if (!navigator.onLine || !registrationRef.current) return;
      void registrationRef.current.update().catch(() => {
        // Ignore transient offline/network update checks
      });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkForUpdates();
      }
    };

    const interval = window.setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL_MS);
    window.addEventListener('online', checkForUpdates);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', checkForUpdates);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  useEffect(() => {
    if (needRefresh) {
      setDismissed(false);
    }
  }, [needRefresh]);

  if (!needRefresh || dismissed) return null;

  const safety = evaluateUpdateSafety({
    isModalOpen,
    isBackingUp,
    isSyncing,
    hasPendingWrites,
    pendingLocalCount,
  });

  const handleRefresh = async () => {
    if (!safety.canRefreshNow || updating) return;
    setUpdating(true);
    try {
      await updateServiceWorker(true);
    } catch {
      setUpdating(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print fixed left-4 right-4 bottom-4 z-50 mx-auto max-w-lg rounded-xl border border-[#c9dfd4] bg-white px-4 py-3 text-xs text-[#17211d] shadow-lg"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-[#111815]">
            A new version of Rooh e Rawah is ready.
          </p>
          <p className="mt-0.5 leading-relaxed text-[#5a6963]">{safety.message}</p>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Later"
          className="cursor-pointer rounded p-1 text-[#64736c] hover:bg-[#f2f5f3] hover:text-[#111815]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!safety.canRefreshNow || updating}
          onClick={() => void handleRefresh()}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#196144] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#144d36] disabled:cursor-not-allowed disabled:opacity-55"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${updating ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{updating ? 'Updating...' : 'Refresh safely'}</span>
        </button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
        >
          Later
        </button>
      </div>
    </div>
  );
};
