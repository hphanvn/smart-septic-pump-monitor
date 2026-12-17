import React from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100">
          <div className="ui-card max-w-md w-full p-6 space-y-4 text-center">
            <h1 className="text-base font-bold">Something went wrong</h1>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 break-words">
              {this.state.error.message || 'An unexpected display error occurred.'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white font-semibold text-xs"
            >
              Reload Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
