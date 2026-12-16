import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, Loader2, X } from 'lucide-react';
import { sessionsService, usageService } from '../../feathers.js';
import { useCurrentUser } from '../../context/CurrentUserContext.jsx';
import { usageKeys } from '../../queries/keys.js';
import { toastError } from '../../utils/toastError.jsx';
import { BANNER_DANGER, BANNER_WARN } from '../../utils/ui.js';

const SCOPE_LABELS = {
  session: 'Session budget',
  loop: 'Loop budget',
  user_daily: 'Daily user budget',
  user_monthly: 'Monthly user budget',
};

function formatMoney(value) {
  return `$${(Number(value) || 0).toFixed(2)}`;
}

function scopeSentence(scope) {
  const label = SCOPE_LABELS[scope.scope] || scope.scope;
  return `${label}: ${formatMoney(scope.spent_usd)} of ${formatMoney(scope.limit_usd)} (${Math.round(scope.pct)}%)`;
}

function bannerLevel(status) {
  if (!status) return null;
  if (status.exceeded) return 'exceeded';
  if (status.warnings?.length) return 'warning';
  return null;
}

function bannerText(status, level) {
  const scopes = level === 'exceeded' ? status.exceeded_scopes : status.warnings;
  if (!scopes?.length) {
    if (level === 'exceeded') return 'Spend budget exceeded.';
    return 'Spend is near the configured budget.';
  }
  return scopes.map(scopeSentence).join('; ');
}

function BudgetCapEditor({ session, status, onSaved }) {
  const current = status?.session_limit_usd ?? session?.max_budget_usd;
  const [cap, setCap] = useState(current != null ? String(current) : '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (current != null) setCap(String(current));
  }, [current]);

  const save = async (nextValue) => {
    const next = Number(nextValue);
    if (!Number.isFinite(next) || next <= 0) {
      toastError('Failed to update session budget', new Error('Enter a positive USD amount'));
      return;
    }
    setSaving(true);
    try {
      await sessionsService.patch(session.id, { max_budget_usd: next });
      setCap(String(next));
      await onSaved();
    } catch (err) {
      toastError('Failed to update session budget', err);
    } finally {
      setSaving(false);
    }
  };

  const doubleCap = () => {
    const base = Number(current);
    const spent = Number(status?.session_spent_usd) || 0;
    const start = Number.isFinite(base) && base > 0 ? base : Math.max(spent, 1);
    return save(Math.round(start * 2 * 100) / 100);
  };

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save(cap);
      }}
    >
      <label className="flex items-center gap-1.5 text-xs">
        <span>Session cap (USD)</span>
        <input
          aria-label="Session budget cap"
          type="number"
          min="0.01"
          step="0.01"
          value={cap}
          onChange={(event) => setCap(event.target.value)}
          className="w-24 rounded border border-strong bg-page px-2 py-1 text-sm text-fg"
        />
      </label>
      <button
        type="submit"
        disabled={saving}
        className="text-xs font-medium rounded px-2 py-1 bg-fg text-page disabled:opacity-60"
      >
        {saving ? 'Saving…' : 'Save cap'}
      </button>
      <button
        type="button"
        disabled={saving}
        onClick={() => void doubleCap()}
        className="text-xs font-medium rounded px-2 py-1 border border-strong hover:bg-control disabled:opacity-60"
      >
        Double cap
      </button>
    </form>
  );
}

export default function SessionStatusBanners({
  session,
  isArchiving,
  isReadonly,
  error,
  onDismissError,
}) {
  const { currentUser } = useCurrentUser();
  const queryClient = useQueryClient();
  const sessionId = session?.id ?? null;
  const budgetQuery = useQuery({
    queryKey: usageKeys.budgetStatus({ session_id: sessionId }),
    queryFn: () => usageService.budgetStatus({ session_id: sessionId }),
    enabled: sessionId != null,
  });
  const level = bannerLevel(budgetQuery.data);
  const isOwner =
    session?.user_id != null &&
    currentUser?.id != null &&
    String(session.user_id) === String(currentUser.id);
  const bannerClass = level === 'exceeded' ? BANNER_DANGER : BANNER_WARN;

  const refreshBudget = () =>
    queryClient.invalidateQueries({
      queryKey: usageKeys.budgetStatus({ session_id: sessionId }),
      refetchType: 'active',
    });

  return (
    <>
      {session && isArchiving && (
        <div className="shrink-0 flex items-center gap-2 px-3 sm:px-4 py-2 bg-control/80 border-b border-strong text-fg-muted text-xs">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-accent/80" />
          <span>Archiving session — removing worktree…</span>
        </div>
      )}
      {session && isReadonly && session.archived_at && (
        <div className="shrink-0 flex items-center gap-2 px-3 sm:px-4 py-2 bg-control/80 border-b border-strong text-fg-muted text-xs">
          <span>This session has been deleted — read only</span>
        </div>
      )}

      {level && (
        <div
          role="status"
          className={`shrink-0 flex flex-wrap items-center gap-2 px-3 sm:px-4 py-2 rounded-none border-x-0 border-t-0 ${bannerClass} text-sm`}
        >
          {level === 'exceeded' ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span className="flex-1 min-w-0">
            {level === 'exceeded' ? 'Budget exceeded. ' : 'Budget warning. '}
            {bannerText(budgetQuery.data, level)}
          </span>
          {isOwner && (
            <BudgetCapEditor session={session} status={budgetQuery.data} onSaved={refreshBudget} />
          )}
        </div>
      )}

      {error && (
        <div
          className={`shrink-0 flex items-center gap-2 px-3 sm:px-4 py-2 rounded-none border-x-0 border-t-0 ${BANNER_DANGER} text-sm`}
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="flex-1 min-w-0">{error}</span>
          <button
            type="button"
            onClick={onDismissError}
            className="shrink-0 p-1 rounded hover:bg-danger/50 text-danger"
            aria-label="Dismiss"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </>
  );
}
