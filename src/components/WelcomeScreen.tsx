import React from 'react';
import { BookOpen, Cloud, FileDown, HardDrive, Lock, MessageCircle } from 'lucide-react';
import type { AuthorizedOfflineProfile } from '../lib/offlineAuth';

interface WelcomeScreenProps {
  isOnline: boolean;
  authError: string | null;
  hasOfflinePassword: boolean;
  authorizedOfflineProfile: AuthorizedOfflineProfile | null;
  signedOutOfflineNotice: boolean;
  onSignInGoogle: () => void;
  onOpenOfflinePassword: () => void;
  onContinueOffline: () => void;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  isOnline,
  authError,
  hasOfflinePassword,
  authorizedOfflineProfile,
  onSignInGoogle,
  onOpenOfflinePassword,
  onContinueOffline,
}) => {
  return (
    <div className="flex min-h-dvh flex-col bg-[#f8f9f8] text-[#17211d]">
      <header className="flex items-center justify-between gap-6 border-b border-[#e4e9e6] bg-white px-6 py-3.5 sm:px-14 lg:px-24">
        <span className="text-lg font-bold tracking-tight text-[#111815] whitespace-nowrap shrink-0">
          Rooh e <span className="text-[#196144]">Rawah</span>
        </span>
        <button
          type="button"
          onClick={onSignInGoogle}
          className="cursor-pointer rounded-lg bg-[#196144] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#144d36] whitespace-nowrap shrink-0"
        >
          Sign in with Google
        </button>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 items-center px-6 py-12 sm:px-10">
        <div className="grid w-full items-center gap-12 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <h1 className="max-w-md text-[clamp(2.25rem,4vw,3.1rem)] font-bold leading-[1.08] tracking-tight text-[#111815] [text-wrap:balance]">
              Dukaan ka khata, synced and simple
            </h1>
            <p className="mt-4 max-w-md text-[15px] leading-relaxed text-[#5a6963]">
              Manage customer credit and supplier accounts privately from your phone or shop counter.
              Sign in with Google for cloud sync, or use offline mode protected by your own local
              password.
            </p>

            {authError && (
              <p
                role="alert"
                className="mt-4 max-w-md rounded-lg border border-[#f1d3cf] bg-[#fdf3f2] px-3.5 py-2.5 text-sm text-[#9f2719]"
              >
                {authError}
              </p>
            )}

            <div className="mt-7 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onSignInGoogle}
                className="cursor-pointer rounded-lg bg-[#196144] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#144d36] whitespace-nowrap shrink-0"
              >
                Continue with Google
              </button>

              <button
                type="button"
                onClick={onOpenOfflinePassword}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#d4ddd8] bg-white px-4 py-2.5 text-sm font-medium text-[#22302a] transition-colors hover:bg-[#f1f4f2] whitespace-nowrap shrink-0"
              >
                <HardDrive className="h-4 w-4 text-[#196144] shrink-0" aria-hidden="true" />
                <span>{hasOfflinePassword ? 'Use offline (password)' : 'Use offline on this device'}</span>
              </button>

              {authorizedOfflineProfile && (
                <button
                  type="button"
                  onClick={onContinueOffline}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#d4ddd8] bg-white px-4 py-2.5 text-sm font-medium text-[#22302a] transition-colors hover:bg-[#f1f4f2]"
                >
                  <Lock className="h-4 w-4 text-[#196144] shrink-0" aria-hidden="true" />
                  <span>Continue as {authorizedOfflineProfile.email}</span>
                </button>
              )}
            </div>

            {!isOnline && (
              <p className="mt-3 max-w-md text-xs font-medium text-[#b45309]">
                No internet detected — use offline mode with your local password to keep working.
              </p>
            )}
          </div>

          <section
            aria-label="Built for daily shop work"
            className="rounded-2xl border border-[#e6ebe8] bg-white p-7 sm:p-8 lg:col-span-5"
          >
            <h2 className="text-sm font-bold text-[#111815]">Built for daily shop work</h2>
            <ul className="mt-5 space-y-5">
              <li className="flex items-start gap-3">
                <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-[#196144]" aria-hidden="true" />
                <div>
                  <h3 className="text-[13px] font-semibold text-[#17211d]">
                    Customer and supplier khata
                  </h3>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#64736c]">
                    Track udhaar, payments, CNIC, inactive customers, and itemized saman lists with
                    auto-calculated totals.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#196144]" aria-hidden="true" />
                <div>
                  <h3 className="text-[13px] font-semibold text-[#17211d]">
                    WhatsApp reminders & statements
                  </h3>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#64736c]">
                    Send polite payment reminders formatted for Pakistani numbers and print clean
                    account statements directly.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <Cloud className="mt-0.5 h-4 w-4 shrink-0 text-[#196144]" aria-hidden="true" />
                <div>
                  <h3 className="text-[13px] font-semibold text-[#17211d]">
                    Cloud sync with private access
                  </h3>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#64736c]">
                    Your ledger saves locally offline, syncs securely in Firestore, and stays
                    private to your Google account.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <FileDown className="mt-0.5 h-4 w-4 shrink-0 text-[#196144]" aria-hidden="true" />
                <div>
                  <h3 className="text-[13px] font-semibold text-[#17211d]">
                    Compatible JSON backups
                  </h3>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#64736c]">
                    Export complete or single-person backups and import files from your previous
                    browser prototype anytime.
                  </p>
                </div>
              </li>
            </ul>
          </section>
        </div>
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
