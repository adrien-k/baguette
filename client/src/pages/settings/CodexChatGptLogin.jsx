import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { codexLoginService } from '../../feathers.js';
import { toastError } from '../../utils/toastError.jsx';
import toast from 'react-hot-toast';
import { GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../../utils/buttonStyles.js';

const POLL_INTERVAL_MS = 2000;

function statusMessage(login, waiting) {
  if (login.status === 'failed') return login.error || 'ChatGPT sign-in failed.';
  if (login.status === 'unknown') {
    return 'The sign-in was interrupted by a server restart — start again.';
  }
  if (login.message) return login.message;
  return waiting ? 'Waiting for you to complete sign-in…' : 'Sign in to continue…';
}

/**
 * "Sign in with ChatGPT" device-code login for Codex agent configurations.
 * Runs the codex-acp OAuth flow via the `codex-login` service: start, show the
 * one-time code + link, then poll until the adapter confirms the login.
 */
export default function CodexChatGptLogin({
  configId = null,
  sdk,
  disabled = false,
  onAuthenticated,
}) {
  const [login, setLogin] = useState(null); // { login_id, status, verification_url, user_code, message, error }
  const [starting, setStarting] = useState(false);
  const pollTimerRef = useRef(null);
  const activeRef = useRef(false);

  useEffect(
    () => () => {
      activeRef.current = false;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    },
    []
  );

  const finishPolling = () => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const startPolling = (loginId) => {
    activeRef.current = true;
    finishPolling();
    pollTimerRef.current = setInterval(async () => {
      if (!activeRef.current) return;
      try {
        const next = await codexLoginService.status({ login_id: loginId });
        setLogin(next);
        if (next.status === 'completed' || next.status === 'already_authenticated') {
          finishPolling();
          toast.success('Codex is signed in with ChatGPT');
          onAuthenticated?.();
        } else if (next.status === 'failed') {
          finishPolling();
          toastError('ChatGPT sign-in failed', new Error(next.error || 'Sign-in failed'));
        } else if (next.status === 'cancelled' || next.status === 'unknown') {
          finishPolling();
        }
      } catch (err) {
        if (err?.code === 404 || err?.name === 'NotFound') {
          finishPolling();
          setLogin((current) => (current ? { ...current, status: 'unknown' } : null));
        }
        // Other transient poll errors are ignored; the next tick retries.
      }
    }, POLL_INTERVAL_MS);
  };

  const handleStart = async () => {
    setStarting(true);
    try {
      const payload = configId != null ? { id: configId } : { sdk: sdk || 'codex' };
      const result = await codexLoginService.start(payload);
      setLogin(result);
      if (result.status === 'completed' || result.status === 'already_authenticated') {
        toast.success('Codex is signed in with ChatGPT');
        onAuthenticated?.();
        return;
      }
      if (result.verification_url) {
        window.open(result.verification_url, '_blank', 'noopener');
      }
      if (result.status === 'pending' || result.status === 'starting') {
        startPolling(result.login_id);
      }
    } catch (err) {
      toastError('Failed to start ChatGPT sign-in', err);
    } finally {
      setStarting(false);
    }
  };

  const handleCancel = async () => {
    finishPolling();
    activeRef.current = false;
    const current = login;
    setLogin(null);
    if (!current?.login_id) return;
    try {
      await codexLoginService.cancel({ login_id: current.login_id });
    } catch {
      // A cancelled or already-finished login is fine to abandon.
    }
  };

  const waiting = login && (login.status === 'pending' || login.status === 'starting');
  const done = login && (login.status === 'completed' || login.status === 'already_authenticated');

  return (
    <div className="space-y-2">
      {!login && (
        <button
          type="button"
          className={PRIMARY_BUTTON_SIZED}
          onClick={handleStart}
          disabled={disabled || starting}
        >
          {starting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Starting…
            </>
          ) : (
            'Sign in with ChatGPT'
          )}
        </button>
      )}
      {login && !done && (
        <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
          <div className="flex items-start gap-2 text-xs text-fg-muted">
            {waiting && <Loader2 className="w-3.5 h-3.5 animate-spin mt-0.5 shrink-0" />}
            <span>{statusMessage(login, waiting)}</span>
          </div>
          {login.user_code && (
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-semibold text-heading tracking-wide select-all">
                {login.user_code}
              </span>
              <span className="text-xs text-faint">enter this code on the sign-in page</span>
            </div>
          )}
          {login.verification_url && (
            <a
              href={login.verification_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-info hover:underline"
            >
              <ExternalLink className="w-3 h-3" />
              Open ChatGPT sign-in
            </a>
          )}
          <div className="flex items-center justify-between gap-2">
            <button type="button" className={GHOST_BUTTON_CLASS} onClick={handleCancel}>
              Cancel sign-in
            </button>
            {login.verification_url && (
              <button
                type="button"
                className={GHOST_BUTTON_CLASS}
                onClick={() => window.open(login.verification_url, '_blank', 'noopener')}
              >
                Reopen page
              </button>
            )}
          </div>
        </div>
      )}
      {done && (
        <div className="rounded-lg border border-border bg-surface p-3 text-xs text-fg-muted">
          Signed in with ChatGPT. Login state is stored per Baguette account; the API key field
          stays optional.
        </div>
      )}
    </div>
  );
}
