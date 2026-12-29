import React, { useState } from 'react';
import { CheckCircle2, Download, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  showInstalledBadge?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  showInstalledBadge = false,
}) => {
  const { isInstallable, isInstalled, isStandalone, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || isStandalone) {
    if (!showInstalledBadge) return null;
    return (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#c9dfd4] bg-[#f1f7f4] px-3 py-2 text-xs font-medium text-[#144d36] whitespace-nowrap shrink-0">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Installed on this device</span>
      </span>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label="Install Rooh e Rawah"
        title="Install Rooh e Rawah on this device"
        className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#c9d6cf] bg-white font-medium text-[#196144] transition-colors hover:bg-[#edf3f0] whitespace-nowrap shrink-0 ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs'
        }`}
      >
        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className={compact ? 'hidden sm:inline' : ''}>Install Rooh e Rawah</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label="Install Rooh e Rawah"
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#c9d6cf] bg-white font-medium text-[#196144] transition-colors hover:bg-[#edf3f0] whitespace-nowrap shrink-0 ${
            compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs'
          }`}
        >
          <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className={compact ? 'hidden sm:inline' : ''}>Install Rooh e Rawah</span>
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Install on iPhone or iPad"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          >
            <div className="w-full max-w-sm rounded-xl border border-[#e3e8e5] bg-white p-6">
              <div className="flex items-start justify-between gap-4">
                <h2 className="text-base font-semibold text-[#17211d]">
                  Install on iPhone / iPad
                </h2>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install instructions"
                  className="cursor-pointer rounded-md p-1 text-[#5d6c65] hover:bg-[#f2f5f3]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-[#42524c]">
                <li>Tap the Share button in Safari.</li>
                <li>Scroll down and tap Add to Home Screen.</li>
                <li>Open Rooh e Rawah anytime — even when offline.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full cursor-pointer rounded-lg bg-[#196144] py-2 text-sm font-medium text-white hover:bg-[#144d36]"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
