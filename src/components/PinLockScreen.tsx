import React, { useEffect, useState } from 'react';
import { Lock, LogOut } from 'lucide-react';
import { formatLockoutRemaining, getLockoutRemainingMs } from '../lib/offlineAuth';

interface PinLockScreenProps {
  email: string;
  lockoutUntilMs: number;
  isOnline: boolean;
  onUnlock: (pin: string) => Promise<{ ok: boolean; error: string | null; lockoutRemainingMs: number }>;
  onSignInGoogle: () => void;
  onSignOut: () => void;
}

export const PinLockScreen: React.FC<PinLockScreenProps> = ({
  email,
  lockoutUntilMs,
  isOnline,
  onUnlock,
  onSignInGoogle,
  onSignOut,
}) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [remainingMs, setRemainingMs] = useState(() => getLockoutRemainingMs({ lockoutUntilMs }));

  useEffect(() => {
    setRemainingMs(getLockoutRemainingMs({ lockoutUntilMs }));
    if (!lockoutUntilMs || lockoutUntilMs <= Date.now()) return;
    const timer = window.setInterval(() => {
      const next = getLockoutRemainingMs({ lockoutUntilMs });
      setRemainingMs(next);
      if (next <= 0) {
        window.clearInterval(timer);
        setError(null);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [lockoutUntilMs]);

  const lockedOut = remainingMs > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockedOut || submitting) return;
    if (pin.length !== 4) {
      setError('Enter your 4-digit PIN.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await onUnlock(pin);
      if (!result.ok) {
        setError(result.error || 'Incorrect PIN.');
        setPin('');
        if (result.lockoutRemainingMs > 0) {
          setRemainingMs(result.lockoutRemainingMs);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[#f7f9f8] text-[#17211d]">
      <header className="flex items-center justify-between gap-4 border-b border-[#e4e9e6] bg-white px-6 py-3.5 sm:px-10">
        <span className="text-lg font-bold tracking-tight text-[#111815]">
          Rooh e <span className="text-[#196144]">Rawah</span>
        </span>
        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Sign out</span>
        </button>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 items-center px-6 py-12">
        <section className="w-full rounded-2xl border border-[#e3e8e5] bg-white p-7 shadow-xs">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#edf4f0] text-[#196144]">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-bold tracking-tight text-[#111815]">
            Unlock Existing Account Offline
          </h1>
          <p className="mt-1 text-sm text-[#5d6c65]">
            Enter your 4-digit PIN to open saved records for{' '}
            <strong className="text-[#17211d]">{email}</strong> on this device.
          </p>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
            <div>
              <label htmlFor="offline-pin-input" className="block text-xs font-medium text-[#3b4a44]">
                4-digit PIN
              </label>
              <input
                id="offline-pin-input"
                type="password"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={4}
                disabled={lockedOut || submitting}
                value={pin}
                onChange={(e) => {
                  const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 4);
                  setPin(digitsOnly);
                  if (error && !lockedOut) setError(null);
                }}
                placeholder="••••"
                autoFocus
                className="mt-1.5 w-full rounded-lg border border-[#d4ddd8] px-4 py-3 text-center font-mono text-2xl tracking-[0.6em] text-[#111815] focus:border-[#196144] focus:outline-none disabled:bg-[#f2f5f3]"
              />
            </div>

            {lockedOut && (
              <p
                role="alert"
                className="rounded-lg border border-[#f1d3cf] bg-[#fdf3f2] px-3 py-2 text-xs text-[#9f2719]"
              >
                Too many wrong tries. Wait <strong>{formatLockoutRemaining(remainingMs)}</strong> to try
                again, or sign in with Google online to reset the lock.
              </p>
            )}

            {error && !lockedOut && (
              <p role="alert" className="text-xs font-medium text-[#9f2719]">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={lockedOut || submitting || pin.length !== 4}
              className="w-full cursor-pointer rounded-lg bg-[#196144] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#144d36] disabled:cursor-not-allowed disabled:opacity-55"
            >
              {submitting ? 'Checking PIN...' : 'Unlock khata'}
            </button>
          </form>

          <div className="mt-5 border-t border-[#eef2ef] pt-4">
            <p className="text-xs leading-relaxed text-[#64736c]">
              Forgot your PIN? Connect to the internet and sign in with Google to unlock and reset it.
              Your cloud and local records are never deleted by wrong PIN attempts.
            </p>
            <button
              type="button"
              onClick={onSignInGoogle}
              disabled={!isOnline}
              className="mt-3 w-full cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-4 py-2 text-xs font-semibold text-[#22302a] hover:bg-[#f2f5f3] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isOnline ? 'Sign in with Google instead' : 'Connect internet to reset via Google'}
            </button>
          </div>
        </section>
      </main>
    </div>
  );
};
