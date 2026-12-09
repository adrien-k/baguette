import { Link } from 'react-router-dom';
import { Clock, Eye } from 'lucide-react';
import { agentAccessibleTitle } from '@baguette/shared/agent-display-title.js';
import { sessionHref } from '@baguette/shared/session-scope.js';
import { useActiveWatchedAgents } from '../../hooks/useActiveWatchedAgents.js';
import { useFilterRoutes } from '../../hooks/useFilterRoutes.js';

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

function watchStatusLabel(watch: ActiveWatch) {
  if (watch.status === 'approval' || isWaitingForUsageLimitReset(watch)) return 'waiting';
  return 'running';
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

/** Active sessions and agents the open agent is watching, pinned with plans and running commands. */
export default function ChatActiveWatches({
  observerAgentId,
  currentSessionId,
}: {
  observerAgentId?: number | null;
  currentSessionId?: number | null;
}) {
  const { sessionUrl } = useFilterRoutes();
  const { watches, loading } = useActiveWatchedAgents(observerAgentId, {
    enabled: observerAgentId != null,
  });

  if (loading || watches.length === 0) return null;

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-xs text-faint"
      aria-label="Active watched agents"
    >
      <span className="inline-flex items-center gap-1.5 shrink-0 text-secondary">
        <Eye
          className="w-3.5 h-3.5 text-accent/80 shrink-0 motion-safe:animate-pulse"
          aria-hidden
        />
        Watching
      </span>
      {watches.map((watch: ActiveWatch) => {
        const to = `${watchPath(watch, currentSessionId, sessionUrl)}?agent=${watch.agent_id}&view=chat`;
        const waitingForReset = isWaitingForUsageLimitReset(watch);
        return (
          <Link
            key={`${watch.session_id}-${watch.agent_id}`}
            to={to}
            title={waitingForReset ? 'Waiting for usage limit reset' : undefined}
            className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line/80 bg-inset/30 px-2 py-1 text-secondary transition-colors hover:border-line hover:bg-inset/50"
          >
            {waitingForReset && (
              <Clock className="w-3 h-3 text-warning shrink-0" aria-label="Waiting for reset" />
            )}
            <span className="min-w-0 truncate font-medium text-accent">
              {activeWatchLabel(watch, currentSessionId)}
            </span>
            <span className="shrink-0 text-[10px] uppercase tracking-wide text-faint">
              {watchStatusLabel(watch)}
            </span>
          </Link>
        );
      })}
    </div>
  );
}
