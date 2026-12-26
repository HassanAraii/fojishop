import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error): void {
    console.error('Application error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-[#f6f8f7] p-6">
          <div className="w-full max-w-md rounded-xl border border-[#e3e8e5] bg-white p-6 text-center">
            <AlertTriangle className="mx-auto h-7 w-7 text-[#b45309]" aria-hidden="true" />
            <h1 className="mt-3 text-lg font-semibold text-[#17211d]">Something went wrong</h1>
            <p className="mt-1.5 text-sm text-[#5d6c65]">
              Your offline records remain safely stored on this device. Try reloading the page.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#196144] px-4 py-2 text-sm font-medium text-white hover:bg-[#144d36]"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Reload</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
