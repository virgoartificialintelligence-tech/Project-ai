import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  info: ErrorInfo | null;
}

/**
 * Catches render errors so a single bad component cannot white-screen the app.
 * Previously any thrown error unmounted the whole tree and left a blank page with
 * no way forward — losing the user's unsaved workspace, which is only persisted
 * on a debounce.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ error, info });
    // Keep the detail in the console for debugging without a telemetry backend.
    console.error('UI crashed:', error, info.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleReset = (): void => {
    this.setState({ error: null, info: null });
  };

  render(): ReactNode {
    if (!this.state.error) return this.props.children;

    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-zinc-950 p-6 text-zinc-200">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/10">
          <AlertTriangle className="h-6 w-6 text-rose-400" />
        </div>
        <h1 className="text-lg font-semibold">Something in the interface crashed</h1>
        <p className="max-w-md text-center text-sm text-zinc-400">
          Your workspace is saved in this browser. Reload to continue, or try rendering
          again to recover the current session.
        </p>
        <pre className="max-h-40 w-full max-w-lg overflow-auto rounded-lg border border-zinc-800 bg-zinc-900 p-3 text-[11px] text-rose-300">
          {this.state.error.message}
        </pre>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-500"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Try again
          </button>
          <button
            type="button"
            onClick={this.handleReload}
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            Reload the app
          </button>
        </div>
      </div>
    );
  }
}
