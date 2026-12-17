import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { sessionHasUnreadActivity } from '@baguette/shared/session-unread.js';
import { useFilterRoutes } from '../hooks/useFilterRoutes.js';
import CardRepoBadge from './CardRepoBadge.jsx';
import SessionIdLabel from './SessionIdLabel.jsx';
import CountChevronToggle from './CountChevronToggle.jsx';
import ArchiveSession from './ArchiveSession.jsx';
import StopSession, { isSessionStoppable } from './StopSession.jsx';
import SessionAgentTree from './SessionAgentTree.jsx';
import SessionListIndicator, { SessionUnreadDot } from './SessionListIndicator.jsx';
import ReviewInProgressBadge, { isReviewInProgress } from './ReviewInProgressBadge.jsx';
import { SessionLoopIcon } from './SessionLoopIndicator.jsx';
import { SessionIntegrationIcon } from './SessionIntegrationIndicator.jsx';
import { sessionDisplayTitle } from '../pages/session/sessionListDisplay.js';
import { useCurrentUser } from '../context/CurrentUserContext.jsx';
import { formatCompactRelativeTime } from '../utils/dates.js';
import { LIST_SCOPE_SHARED, isSessionOwner } from '@baguette/shared/session-sharing.js';
import ListOwnerLabel from './ListOwnerLabel.jsx';
import TrailingHoverActions from './TrailingHoverActions.jsx';

function sessionRowAction(session, { isOwner, isArchiving, onArchive }) {
  if (session.archived_at || isArchiving) return null;
  if (isSessionStoppable(session)) return <StopSession session={session} />;
  if (!isOwner) return null;
  return <ArchiveSession session={session} overlay onArchive={() => onArchive?.(session)} />;
}

function SessionRowActions({ activeLabel, sessionHighlighted, action }) {
  const label = activeLabel ? (
    <span className="shrink-0 text-[10px] leading-4 text-faint tabular-nums" title="Last activity">
      {activeLabel}
    </span>
  ) : null;
  if (!label && !action) return null;
  return (
    <TrailingHoverActions
      className="shrink-0"
      sessionHighlighted={sessionHighlighted}
      groupName="group"
      hideLabelOnMobile={action != null}
      label={label}
    >
      {action}
    </TrailingHoverActions>
  );
}

function entryOuterClass({ inIntegrationGroup, isCurrent, isDimmed }) {
  const dimmed = isDimmed ? 'opacity-50' : '';
  if (inIntegrationGroup) {
    const stateClass = isCurrent ? 'bg-control-hover' : 'hover:bg-control-hover/55';
    return `group rounded-md px-2 py-1.5 text-xs transition-colors ${stateClass} ${dimmed}`.trim();
  }
  const stateClass = isCurrent ? 'pb-1.5' : 'py-2 hover:bg-control-hover/50';
  return `group px-3 text-xs transition-colors ${stateClass} ${dimmed}`.trim();
}

function entryTitleTone(isCurrent, hasUnread) {
  if (isCurrent || hasUnread) return 'font-semibold text-fg';
  return 'font-medium text-heading';
}

export default function MiniSessionEntry({
  session: s,
  currentId,
  onArchive,
  suppressUnreadWhenOpen = false,
  listScope,
  routeAgentId = null,
  autoExpandId = null,
  isMobileList = false,
  onAddBuilder = null,
  showAddBuilder = false,
  inIntegrationGroup = false,
}) {
  const navigate = useNavigate();
  const { currentUser } = useCurrentUser();
  const isOwner = isSessionOwner(s, currentUser);
  const showOwner = listScope === LIST_SCOPE_SHARED || !isOwner;
  const isArchived = !!s.archived_at;
  const isArchiving = !isArchived && s.status === 'archiving';
  const { sessionUrl, showRepoDetails } = useFilterRoutes();
  const isCurrent = String(s.id) === String(currentId);
  const hasUnread = !suppressUnreadWhenOpen && sessionHasUnreadActivity(s);
  const title = sessionDisplayTitle(s);
  const showRepo =
    !inIntegrationGroup && (showRepoDetails || (!isGlobalSession(s) && s.integration_id == null));
  const activeLabel = formatCompactRelativeTime(s.last_activity_at ?? s.updated_at ?? s.created_at);

  const agentChatUrl = (agentId) => {
    const base = sessionUrl(s.id);
    return `${base}?agent=${agentId}&view=chat`;
  };
  const agentTree = Array.isArray(s.agents) ? s.agents : [];
  // Desktop defaults to expanded on the selected session only; mobile defaults
  // to expanded for the last-opened session. Both can be toggled per row.
  const [manuallyExpanded, setManuallyExpanded] = useState(null);
  useEffect(() => {
    setManuallyExpanded(null);
  }, [isCurrent]);
  const defaultExpanded = isMobileList ? String(s.id) === String(autoExpandId) : isCurrent;
  const isExpanded = manuallyExpanded ?? defaultExpanded;
  const showAgentTree = agentTree.length > 0 && isExpanded;

  const highlightShellClass =
    isCurrent && !inIntegrationGroup ? 'relative -mx-3 mb-0.5 bg-control-hover px-3 py-2' : '';

  return (
    <div
      data-testid="mini-session-entry"
      data-session-id={s.id}
      data-selected={isCurrent ? 'true' : 'false'}
      className={entryOuterClass({
        inIntegrationGroup,
        isCurrent,
        isDimmed: isArchived || isArchiving,
      })}
    >
      <div data-testid="mini-session-highlight" className={highlightShellClass}>
        {isCurrent && !inIntegrationGroup ? (
          <span
            aria-hidden
            className="pointer-events-none absolute left-0 top-1 bottom-1 w-0.5 rounded-r bg-brand"
          />
        ) : null}
        <div data-testid="mini-session-title">
          <div className="flex items-start gap-2">
            <span className="mt-0.5 flex w-3.5 shrink-0 items-center justify-center">
              <SessionListIndicator session={s} />
            </span>
            {showOwner && <ListOwnerLabel owner={s.owner} />}
            <Link to={sessionUrl(s.id)} className="flex-1 min-w-0 leading-snug text-left">
              <span className="flex min-w-0 items-center gap-1.5 leading-4">
                <SessionUnreadDot session={s} suppressUnread={suppressUnreadWhenOpen} />
                <span className={`min-w-0 truncate ${entryTitleTone(isCurrent, hasUnread)}`}>
                  {title}
                </span>
                {s.loop_id && <SessionLoopIcon />}
                {s.integration_id != null && !showRepo && !inIntegrationGroup && (
                  <SessionIntegrationIcon integrationId={s.integration_id} />
                )}
                {isReviewInProgress(s) && !isArchiving && <ReviewInProgressBadge compact />}
              </span>
              <span className="mt-0.5 flex items-center gap-1.5">
                {showRepo && (
                  <CardRepoBadge
                    show
                    className="min-w-0 text-[11px]"
                    isGlobal={isGlobalSession(s)}
                    repoFullName={s.repo_full_name}
                    integrationId={s.integration_id}
                  />
                )}
                <SessionIdLabel sessionId={s.id} />
              </span>
            </Link>
            {agentTree.length > 0 && (
              <CountChevronToggle
                count={agentTree.length}
                expanded={isExpanded}
                onToggle={() => setManuallyExpanded(!isExpanded)}
                testId="session-agents-toggle"
                expandLabel="Show agents"
                collapseLabel="Hide agents"
              />
            )}
            {isArchiving && (
              <span className="shrink-0 text-[10px] leading-4 text-accent/90">Archiving…</span>
            )}
            <SessionRowActions
              activeLabel={activeLabel}
              sessionHighlighted={isCurrent}
              action={sessionRowAction(s, { isOwner, isArchiving, onArchive })}
            />
          </div>
        </div>
        {showAgentTree && (
          <SessionAgentTree
            agents={agentTree}
            currentAgentId={routeAgentId}
            canManage={isOwner && !isArchived && !isArchiving}
            onSelectAgent={(agent) => navigate(agentChatUrl(agent.id))}
            onAddBuilder={
              showAddBuilder && onAddBuilder
                ? () => {
                    onAddBuilder(s);
                  }
                : undefined
            }
            showAddBuilder={showAddBuilder && isOwner && !isArchived && !isArchiving}
            showOwnerGutter={showOwner}
            sessionHighlighted={isCurrent}
          />
        )}
      </div>
    </div>
  );
}
