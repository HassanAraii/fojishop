import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import {
  ADMIN_PASSWORD_MIN_LENGTH,
  formatLockoutRemaining,
  getLockoutRemainingMs,
  validateAdminPasswordSetup,
} from '../lib/adminPassword';
import { PWAInstallButton } from './PWAInstallButton';

interface AdminLoginScreenProps {
  hasPasswordSet: boolean;
  lockoutUntilMs: number;
  isOnline: boolean;
  authError: string | null;
  onLogin: (password: string) => Promise<{ ok: boolean; error: string | null; lockoutRemainingMs: number }>;
  onSetupPassword: (password: string) => Promise<{ ok: boolean; error: string | null }>;
  onRecoverWithGoogle: () => void;
}

export const AdminLoginScreen: React.FC<AdminLoginScreenProps> = ({
  hasPasswordSet,
  lockoutUntilMs,
  isOnline,
  authError,
  onLogin,
  onSetupPassword,
  onRecoverWithGoogle,
}) => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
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

  const lockedOut = hasPasswordSet && remainingMs > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || lockedOut) return;
    setError(null);

    if (!hasPasswordSet) {
      const validationErr = validateAdminPasswordSetup(password, confirmPassword);
      if (validationErr) {
        setError(validationErr);
        return;
      }
      setSubmitting(true);
      try {
        const res = await onSetupPassword(password);
        if (!res.ok) {
          setError(res.error || 'Could not save Admin Password.');
        } else {
          setPassword('');
          setConfirmPassword('');
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!password) {
      setError('Enter your Admin Password.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await onLogin(password);
      if (!res.ok) {
        setError(res.error || 'Incorrect Admin Password.');
        setPassword('');
        if (res.lockoutRemainingMs > 0) {
          setRemainingMs(res.lockoutRemainingMs);
        }
      } else {
        setPassword('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[#f8f9f8] text-[#17211d]">
      <header className="flex items-center justify-between gap-4 border-b border-[#e4e9e6] bg-white px-6 py-3.5 sm:px-14 lg:px-24">
        <span className="text-lg font-bold tracking-tight text-[#111815] whitespace-nowrap shrink-0">
          Rooh e <span className="text-[#196144]">Rawah</span>
        </span>
        <div className="flex items-center gap-3">
          <PWAInstallButton compact />
          <span className="text-xs text-[#64736c]">Dukaan ka khata</span>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 items-center px-6 py-12">
        <section className="w-full rounded-2xl border border-[#e3e8e5] bg-white p-7 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#edf4f0] text-[#196144]">
              <img
                src="/pwa-192x192.png"
                alt="Rooh e Rawah logo"
                className="h-8 w-8 rounded-lg object-cover"
              />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-[#111815]">
                Rooh e <span className="text-[#196144]">Rawah</span>
              </h1>
              <p className="text-xs text-[#5d6c65]">
                {hasPasswordSet ? 'Admin Login' : 'Set Up Admin Password'}
              </p>
            </div>
          </div>

          <p className="mt-4 text-sm leading-relaxed text-[#5a6963]">
            {hasPasswordSet
              ? 'Enter your Admin Password to unlock access options for this shop device.'
              : `Create a device Admin Password (at least ${ADMIN_PASSWORD_MIN_LENGTH} characters) to lock this app before Google Sign-In and offline access options appear.`}
          </p>

          {(error || authError) && !lockedOut && (
            <p
              role="alert"
              className="mt-4 rounded-lg border border-[#f1d3cf] bg-[#fdf3f2] px-3.5 py-2.5 text-xs font-medium text-[#9f2719]"
            >
              {error || authError}
            </p>
          )}

          {lockedOut && (
            <p
              role="alert"
              className="mt-4 rounded-lg border border-[#f1d3cf] bg-[#fdf3f2] px-3.5 py-2.5 text-xs text-[#9f2719]"
            >
              Too many wrong attempts. Try again in{' '}
              <strong>{formatLockoutRemaining(remainingMs)}</strong>, or verify online with your
              authorized Google account to reset it.
            </p>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="admin-password-input"
                className="block text-xs font-medium text-[#3b4a44]"
              >
                {hasPasswordSet ? 'Admin Password' : 'New Admin Password'}
              </label>
              <div className="relative mt-1.5">
                <input
                  id="admin-password-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={hasPasswordSet ? 'current-password' : 'new-password'}
                  disabled={submitting || lockedOut}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={hasPasswordSet ? 'Enter Admin Password' : `At least ${ADMIN_PASSWORD_MIN_LENGTH} characters`}
                  autoFocus
                  className="w-full rounded-lg border border-[#d4ddd8] py-2.5 pl-3.5 pr-10 text-sm text-[#111815] focus:border-[#196144] focus:outline-none disabled:bg-[#f2f5f3]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-3 text-[#64736c] hover:text-[#111815]"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {!hasPasswordSet && (
              <div>
                <label
                  htmlFor="admin-password-confirm"
                  className="block text-xs font-medium text-[#3b4a44]"
                >
                  Confirm Admin Password
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="admin-password-confirm"
                    type={showConfirm ? 'text' : 'password'}
                    autoComplete="new-password"
                    disabled={submitting}
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Re-enter Admin Password"
                    className="w-full rounded-lg border border-[#d4ddd8] py-2.5 pl-3.5 pr-10 text-sm text-[#111815] focus:border-[#196144] focus:outline-none disabled:bg-[#f2f5f3]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((prev) => !prev)}
                    aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-3 text-[#64736c] hover:text-[#111815]"
                  >
                    {showConfirm ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || lockedOut}
              className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#196144] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#144d36] disabled:cursor-not-allowed disabled:opacity-55"
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>
                {submitting
                  ? hasPasswordSet
                    ? 'Verifying...'
                    : 'Saving...'
                  : hasPasswordSet
                    ? 'Login'
                    : 'Save Admin Password & Continue'}
              </span>
            </button>
          </form>

          {hasPasswordSet && (
            <div className="mt-5 border-t border-[#eef2ef] pt-4">
              <p className="text-[11px] leading-relaxed text-[#64736c]">
                Forgot your Admin Password? Only the authorized Google account
                (<strong>rawahroohe43@gmail.com</strong>) can verify online to unlock and reset it.
              </p>
              <button
                type="button"
                disabled={!isOnline || submitting}
                onClick={onRecoverWithGoogle}
                className="mt-2.5 w-full cursor-pointer rounded-lg border border-[#d4ddd8] bg-white px-4 py-2 text-xs font-semibold text-[#22302a] hover:bg-[#f2f5f3] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {isOnline
                  ? 'Verify with Google to reset password'
                  : 'Connect online to reset via Google'}
              </button>
            </div>
          )}

          <p className="mt-4 flex items-start gap-1.5 text-[11px] leading-relaxed text-[#64736c]">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#196144]" aria-hidden="true" />
            <span>
              This password is an extra local device lock (stored only as a salted PBKDF2 hash).
              Real cloud security is enforced by Google Sign-In and Firestore Security Rules.
            </span>
          </p>
        </section>
      </main>

      <footer className="border-t border-[#e4e9e6] bg-white px-6 py-3.5 sm:px-14 lg:px-24">
        <div className="flex items-center justify-between text-xs text-[#64736c]">
          <span>Rooh e Rawah</span>
          <span>Dukaan ka khata</span>
        </div>
      </footer>
    </div>
  );
};
