import { Component } from 'react';
import { GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../utils/buttonStyles.js';

function isChunkLoadError(error) {
  const name = error?.name || '';
  const message = String(error?.message || '');
  if (name === 'ChunkLoadError') return true;
  if (/Failed to fetch dynamically imported module/i.test(message)) return true;
  if (/error loading dynamically imported module/i.test(message)) return true;
  if (/Loading chunk [\w-]+ failed/i.test(message)) return true;
  return false;
}

function fallbackBody(error) {
  if (isChunkLoadError(error)) {
    return 'A newer version of Baguette may have been deployed, so this page could not load its files. Reload the page to fetch the latest version.';
  }
  return 'This part of the page hit an unexpected error. You can try again, or reload the page.';
}

/**
 * Catches render errors in `children` and shows a recoverable fallback.
 * Pass `resetKey` (pathname, session id + view, …) to clear the error when that key changes.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    // eslint-disable-next-line no-console -- developer signal; the fallback is the user-facing UI
    console.error(this.props.title || 'ErrorBoundary', error, info);
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  handleTryAgain = () => {
    this.setState({ hasError: false, error: null });
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    const { children, title, compact } = this.props;
    if (!this.state.hasError) return children;

    const heading = title || 'Something went wrong';
    const shellClass = compact
      ? 'flex min-h-0 w-full flex-1 flex-col items-start gap-3 overflow-auto border border-line bg-surface p-4 text-fg'
      : 'flex min-h-screen w-full flex-1 flex-col items-start gap-3 overflow-auto bg-surface p-6 text-fg';

    return (
      <div role="alert" className={shellClass}>
        <h2 className={compact ? 'text-sm font-semibold text-fg' : 'text-lg font-semibold text-fg'}>
          {heading}
        </h2>
        <p className="max-w-lg text-sm text-fg-muted">{fallbackBody(this.state.error)}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={PRIMARY_BUTTON_SIZED} onClick={this.handleTryAgain}>
            Try again
          </button>
          <button type="button" className={GHOST_BUTTON_CLASS} onClick={this.handleReload}>
            Reload page
          </button>
        </div>
        <details className="w-full max-w-lg text-sm text-fg-muted">
          <summary className="cursor-pointer text-fg-muted">Error details</summary>
          <pre className="mt-2 overflow-auto whitespace-pre-wrap break-words text-xs text-fg-muted">
            {this.state.error?.message}
          </pre>
        </details>
      </div>
    );
  }
}
