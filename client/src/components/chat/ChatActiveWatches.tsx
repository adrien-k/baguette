import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, Eye, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { agentAccessibleTitle } from '@baguette/shared/agent-display-title.js';
import { sessionHref } from '@baguette/shared/session-scope.js';
import { agentsService } from '../../feathers.js';
import { useActiveWatchedAgents } from '../../hooks/useActiveWatchedAgents.js';
import { useFilterRoutes } from '../../hooks/useFilterRoutes.js';
import { agentWatchKeys } from '../../queries/keys.js';
import { GHOST_BUTTON_CLASS, PRIMARY_BUTTON_SIZED } from '../../utils/buttonStyles.js';
import { toastError } from '../../utils/toastError.jsx';
import { TEXT_SECONDARY } from '../../utils/ui.js';
import Modal, { ModalActions, ModalHeader } from '../Modal.jsx';

type ActiveWatch = {
  agent_id: number;
  ref?: number | null;
  name?: string | null;
  agent_type?: string | null;
  status?: string | null;
  usage_limit_resume_at?: string | null;
  session_id: number;
  session_label?: string | null;
  is_global?: boolean;
  repo_id?: number | null;
};

function isWaitingForUsageLimitReset(watch: ActiveWatch) {
  return Boolean(
    watch.usage_limit_resume_at && watch.status !== 'running' && watch.status !== 'approval'
  );
}

function isActiveWatch(watch: ActiveWatch) {
  return (
    watch.status === 'running' || watch.status === 'approval' || isWaitingForUsageLimitReset(watch)
  );
}

function watchStatusLabel(watch: ActiveWatch) {
  if (watch.status === 'approval' || isWaitingForUsageLimitReset(watch)) return 'waiting';
  if (watch.status === 'running') return 'running';
  if (watch.status === 'completed') return 'completed';
  if (watch.status === 'failed') return 'failed';
  if (watch.status === 'stopped') return 'stopped';
  return watch.status || 'idle';
}

function sessionTitle(watch: ActiveWatch) {
  const label = watch.session_label?.trim();
  if (label) return label;
  if (watch.is_global) return 'Global session';
  return `Session #${watch.session_id}`;
}

export function activeWatchLabel(watch: ActiveWatch, currentSessionId?: number | null) {
  const agentTitle = agentAccessibleTitle(watch);
  if (currentSessionId != null && String(watch.session_id) === String(currentSessionId)) {
    return agentTitle;
  }
  return `${sessionTitle(watch)} · ${agentTitle}`;
}

function watchPath(
  watch: ActiveWatch,
  currentSessionId: number | null | undefined,
  sessionUrl: (id: number) => string
) {
  const sameSession =
    currentSessionId != null && String(watch.session_id) === String(currentSessionId);
  if (sameSession) return sessionUrl(currentSessionId);
  return sessionHref({
    id: watch.session_id,
    is_global: watch.is_global,
    repo_id: watch.repo_id,
  });
}

/** Sessions and agents the open agent is watching (active first, terminal next). */
export default function ChatActiveWatches({
  observerAgentId,
  currentSessionId,
}: {
  observerAgentId?: number | null;
  currentSessionId?: number | null;
}) {
  const queryClient = useQueryClient();
  const { sessionUrl } = useFilterRoutes();
  const { watches, loading } = useActiveWatchedAgents(observerAgentId, {
    enabled: observerAgentId != null,
  });
  const [confirmTarget, setConfirmTarget] = useState<ActiveWatch | null>(null);
  const [unwatching, setUnwatching] = useState(false);

  if (loading || watches.length === 0) return null;

  const hasActiveWatch = watches.some((w: ActiveWatch) => isActiveWatch(w));

  const handleConfirmUnwatch = async () => {
    if (!confirmTarget || observerAgentId == null) return;
    setUnwatching(true);
    try {
      await agentsService.unwatch({
        observer_agent_id: Number(observerAgentId),
        agent_id: confirmTarget.agent_id,
      });
      await queryClient.invalidateQueries({
        queryKey: agentWatchKeys.observer(observerAgentId),
      });
      setConfirmTarget(null);
    } catch (err) {
      toastError('Failed to unwatch agent', err);
    } finally {
      setUnwatching(false);
    }
  };

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-xs text-faint"
      aria-label="Watched agents"
    >
      <span className="inline-flex items-center gap-1.5 shrink-0 text-secondary">
        <Eye
          className={`w-3.5 h-3.5 text-accent/80 shrink-0 ${hasActiveWatch ? 'motion-safe:animate-pulse' : ''}`}
          aria-hidden
        />
        Watching
      </span>
      {watches.map((watch: ActiveWatch) => {
        const label = activeWatchLabel(watch, currentSessionId);
        const active = isActiveWatch(watch);
        const to = `${watchPath(watch, currentSessionId, sessionUrl)}?agent=${watch.agent_id}&view=chat`;
        const waitingForReset = isWaitingForUsageLimitReset(watch);
        return (
          <span
            key={`${watch.session_id}-${watch.agent_id}`}
            className={`inline-flex max-w-full items-center gap-1 rounded-md border bg-inset/30 pl-2 pr-1 py-1 text-secondary transition-colors hover:border-line hover:bg-inset/50 ${
              active ? 'border-line/80' : 'border-line/60 opacity-85'
            }`}
          >
            <Link
              to={to}
              title={waitingForReset ? 'Waiting for usage limit reset' : undefined}
              className="inline-flex min-w-0 items-center gap-1.5"
            >
              {waitingForReset && (
                <Clock className="w-3 h-3 text-warning shrink-0" aria-label="Waiting for reset" />
              )}
              <span className={`min-w-0 truncate font-medium ${active ? 'text-accent' : ''}`}>
                {label}
              </span>
              <span className="shrink-0 text-[10px] uppercase tracking-wide text-faint">
                {watchStatusLabel(watch)}
              </span>
            </Link>
            <button
              type="button"
              onClick={() => setConfirmTarget(watch)}
              aria-label={`Unwatch ${label}`}
              title={`Unwatch ${label}`}
              className="inline-flex shrink-0 items-center justify-center rounded p-0.5 text-faint transition-colors hover:bg-control-hover hover:text-secondary"
            >
              <X className="w-3 h-3" aria-hidden />
            </button>
          </span>
        );
      })}
      {confirmTarget ? (
        <Modal maxWidth="max-w-md">
          <ModalHeader
            title="Stop watching agent?"
            onClose={() => setConfirmTarget(null)}
            disabled={unwatching}
          />
          <p className={`text-sm ${TEXT_SECONDARY} mb-4`}>
            Stop receiving turn-end notifications for{' '}
            <span className="font-medium text-fg">
              {activeWatchLabel(confirmTarget, currentSessionId)}
            </span>
            ?
          </p>
          <ModalActions>
            <button
              type="button"
              onClick={() => setConfirmTarget(null)}
              disabled={unwatching}
              className={GHOST_BUTTON_CLASS}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmUnwatch}
              disabled={unwatching}
              className={PRIMARY_BUTTON_SIZED}
            >
              {unwatching ? 'Unwatching…' : 'Unwatch'}
            </button>
          </ModalActions>
        </Modal>
      ) : null}
    </div>
  );
}
