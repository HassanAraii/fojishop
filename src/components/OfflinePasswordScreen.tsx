import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Lock } from 'lucide-react';
import {
  formatLockoutRemaining,
  getLockoutRemainingMs,
  OFFLINE_PASSWORD_MIN_LENGTH,
} from '../lib/offlineAuth';

interface OfflinePasswordScreenProps {
  hasPassword: boolean;
  lockoutUntilMs: number;
  onCreatePassword: (password: string) => Promise<{ ok: boolean; error: string | null }>;
  onUnlockPassword: (
    password: string
  ) => Promise<{ ok: boolean; error: string | null; lockoutRemainingMs: number }>;
  onBack: () => void;
}

export const OfflinePasswordScreen: React.FC<OfflinePasswordScreenProps> = ({
  hasPassword,
  lockoutUntilMs,
  onCreatePassword,
  onUnlockPassword,
  onBack,
}) => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [remainingMs, setRemainingMs] = useState(() =>
    getLockoutRemainingMs({ lockoutUntilMs })
  );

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

  const lockedOut = hasPassword && remainingMs > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockedOut || submitting) return;
    setError(null);

    if (!hasPassword) {
      if (password.length < OFFLINE_PASSWORD_MIN_LENGTH) {
        setError(`Password must be at least ${OFFLINE_PASSWORD_MIN_LENGTH} characters.`);
        return;
      }
      if (password !== confirmPassword) {
        setError('Both password fields must match.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await onCreatePassword(password);
        if (!res.ok) {
          setError(res.error || 'Could not create offline password.');
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!password) {
      setError('Enter your offline password.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await onUnlockPassword(password);
      if (!res.ok) {
        setError(res.error || 'Wrong password.');
        setPassword('');
        if (res.lockoutRemainingMs > 0) {
          setRemainingMs(res.lockoutRemainingMs);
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
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4ddd8] bg-white px-3 py-1.5 text-xs font-medium text-[#3b4a44] hover:bg-[#f2f5f3]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to sign in</span>
        </button>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 items-center px-6 py-12">
        <section className="w-full rounded-2xl border border-[#e3e8e5] bg-white p-7 shadow-xs">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#edf4f0] text-[#196144]">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-bold tracking-tight text-[#111815]">
            {hasPassword ? 'Unlock offline khata' : 'Create offline password'}
          </h1>
          <p className="mt-1 text-sm leading-relaxed text-[#5d6c65]">
            {hasPassword
              ? 'Enter the offline password for this device to open your local khata.'
              : 'Set a password to protect your offline khata on this device. This local space stays separate from any Google account data.'}
          </p>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
            <div>
              <label htmlFor="offline-password-input" className="block text-xs font-medium text-[#3b4a44]">
                {hasPassword ? 'Offline password' : `Password (at least ${OFFLINE_PASSWORD_MIN_LENGTH} characters)`}
              </label>
              <div className="relative mt-1.5">
                <input
                  id="offline-password-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={hasPassword ? 'current-password' : 'new-password'}
                  disabled={lockedOut || submitting}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error && !lockedOut) setError(null);
                  }}
                  placeholder={hasPassword ? 'Enter password' : 'Create a password'}
                  autoFocus
                  className="w-full rounded-lg border border-[#d4ddd8] py-2.5 pr-10 pl-3.5 text-sm text-[#111815] focus:border-[#196144] focus:outline-none disabled:bg-[#f2f5f3]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-3 text-[#5d6c65] hover:text-[#111815]"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {!hasPassword && (
              <div>
                <label
                  htmlFor="offline-password-confirm"
                  className="block text-xs font-medium text-[#3b4a44]"
                >
                  Confirm password
                </label>
                <input
                  id="offline-password-confirm"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  disabled={submitting}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="Re-enter password"
                  className="mt-1.5 w-full rounded-lg border border-[#d4ddd8] px-3.5 py-2.5 text-sm text-[#111815] focus:border-[#196144] focus:outline-none disabled:bg-[#f2f5f3]"
                />
              </div>
            )}

            {lockedOut && (
              <p
                role="alert"
                className="rounded-lg border border-[#f1d3cf] bg-[#fdf3f2] px-3 py-2 text-xs text-[#9f2719]"
              >
                Too many wrong tries. Wait <strong>{formatLockoutRemaining(remainingMs)}</strong> before
                trying again.
              </p>
            )}

            {error && !lockedOut && (
              <p role="alert" className="text-xs font-medium text-[#9f2719]">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={lockedOut || submitting}
              className="w-full cursor-pointer rounded-lg bg-[#196144] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#144d36] disabled:cursor-not-allowed disabled:opacity-55"
            >
              {submitting
                ? hasPassword
                  ? 'Checking password...'
                  : 'Saving password...'
                : hasPassword
                  ? 'Unlock offline khata'
                  : 'Save password & open offline'}
            </button>
          </form>

          <p className="mt-5 border-t border-[#eef2ef] pt-4 text-xs leading-relaxed text-[#64736c]">
            {hasPassword
              ? 'Your password is stored securely as a salted PBKDF2-SHA256 hash—never in plain text. Your local records are never deleted by wrong password attempts.'
              : 'Your password is stored only as a salted hash on this device. Clearing browser data deletes both the offline password and local offline records, so remember your password and export JSON backups regularly.'}
          </p>
        </section>
      </main>
    </div>
  );
};
