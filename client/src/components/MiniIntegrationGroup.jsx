import { useId, useMemo } from 'react';
import { ChevronDown, Circle, Loader2 } from 'lucide-react';
import IntegrationIcon from './IntegrationIcon.jsx';
import { SessionStatusIcon } from './SessionCard.jsx';
import { useIntegrationsContext } from '../context/IntegrationsContext.jsx';
import { integrationDisplayName } from '../utils/integrationDisplay.js';
import { formatCompactRelativeTime } from '../utils/dates.js';
import { summarizeIntegrationGroup } from '../pages/session/sessionListDisplay.js';

function IntegrationGroupStatus({ runningCount, awaitingCount, failedCount }) {
  if (runningCount > 0) {
    const label = runningCount === 1 ? '1 session running' : `${runningCount} sessions running`;
    return (
      <span
        data-testid="integration-group-status"
        data-status="running"
        title={label}
        aria-label={label}
        className="inline-flex shrink-0 items-center"
      >
        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-success" aria-hidden />
      </span>
    );
  }
  if (awaitingCount > 0) {
    const label =
      awaitingCount === 1
        ? '1 session awaiting approval'
        : `${awaitingCount} sessions awaiting approval`;
    return (
      <span
        data-testid="integration-group-status"
        data-status="approval"
        title={label}
        aria-label={label}
        className="inline-flex shrink-0 items-center"
      >
        <SessionStatusIcon status="approval" compact aria-hidden />
      </span>
    );
  }
  if (failedCount > 0) {
    const label = failedCount === 1 ? '1 failed session' : `${failedCount} failed sessions`;
    return (
      <span
        data-testid="integration-group-status"
        data-status="failed"
        title={label}
        aria-label={label}
        className="inline-flex shrink-0 items-center"
      >
        <SessionStatusIcon status="failed" compact aria-hidden />
      </span>
    );
  }
  return null;
}

function integrationNameTone(expanded, containsCurrent, hasUnread) {
  if (expanded || containsCurrent) return 'font-medium text-fg';
  if (hasUnread) return 'font-semibold text-fg';
  return 'font-medium text-heading';
}

function integrationIconTone(expanded, containsCurrent, runningCount) {
  if (expanded || containsCurrent) return 'text-accent';
  if (runningCount > 0) return 'text-success';
  return 'text-secondary';
}

/**
 * Expandable bot row in the session sidebar for Slack / Telegram integrations.
 * Clicking anywhere on the header row toggles its nested sessions inline.
 */
export default function MiniIntegrationGroup({
  integrationId,
  sessions,
  expanded,
  onToggle,
  containsCurrent = false,
  routeSessionId = null,
  suppressOpenSessionUnread = false,
  children,
}) {
  const listId = useId();
  const { getIntegrationById } = useIntegrationsContext();
  const integration = getIntegrationById(integrationId);
  const name = integrationDisplayName(integration);

  const summary = useMemo(
    () =>
      summarizeIntegrationGroup(sessions, {
        routeSessionId,
        suppressOpenSessionUnread,
      }),
    [sessions, routeSessionId, suppressOpenSessionUnread]
  );

  const activeLabel = formatCompactRelativeTime(summary.latestActivityAt);
  const toggleActionLabel = expanded ? `Hide ${name} sessions` : `Show ${name} sessions`;
  const showCollapsedMeta = !expanded;

  const containerClass = expanded
    ? 'my-1 border-y border-line/80 bg-page/55 pb-1'
    : 'transition-colors';
  const headerHoverClass = expanded ? 'hover:bg-control-hover/40' : 'hover:bg-control-hover/50';
  const archivedClass = !expanded && summary.allArchived ? 'opacity-55' : '';
  const pillToneClass = expanded
    ? 'border-strong/80 bg-control-hover/80 text-fg'
    : 'border-line/80 bg-control/70 text-fg-muted group-hover/integration:bg-control-hover group-hover/integration:text-fg';

  return (
    <div
      data-testid="session-integration-group"
      data-integration-id={integrationId}
      data-expanded={expanded ? 'true' : 'false'}
      className={containerClass}
    >
      <button
        type="button"
        data-testid="session-integration-toggle"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-label={toggleActionLabel}
        title={toggleActionLabel}
        onClick={onToggle}
        className={`group/integration flex w-full items-start gap-2 px-3 py-2 text-left text-xs transition-colors ${headerHoverClass} ${archivedClass}`}
      >
        <span className="mt-0.5 flex w-3.5 shrink-0 items-center justify-center">
          <IntegrationIcon
            type={integration?.type}
            className={`h-3.5 w-3.5 shrink-0 transition-colors ${integrationIconTone(
              expanded,
              containsCurrent,
              summary.runningCount
            )}`}
          />
        </span>
        <span className="min-w-0 flex-1 leading-snug">
          <span className="flex min-w-0 items-center gap-1.5 leading-4">
            {showCollapsedMeta && summary.hasUnread ? (
              <Circle
                data-testid="integration-group-unread"
                className="h-2 w-2 shrink-0 fill-brand text-brand"
                aria-label="Unread activity"
                title="Unread activity"
              />
            ) : null}
            <span
              className={`min-w-0 truncate ${integrationNameTone(
                expanded,
                containsCurrent,
                summary.hasUnread
              )}`}
            >
              {name}
            </span>
            {showCollapsedMeta ? (
              <IntegrationGroupStatus
                runningCount={summary.runningCount}
                awaitingCount={summary.awaitingCount}
                failedCount={summary.failedCount}
              />
            ) : null}
          </span>
          {showCollapsedMeta && summary.latestTitle ? (
            <span
              data-testid="integration-group-preview"
              className="mt-0.5 block truncate text-[11px] leading-4 text-faint"
            >
              {summary.latestTitle}
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            className={`inline-flex shrink-0 items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10px] leading-3.5 font-medium transition-colors ${pillToneClass}`}
          >
            <span className="tabular-nums">{summary.count}</span>
            <ChevronDown
              className={`h-3 w-3 transition-transform ${expanded ? '' : '-rotate-90'}`}
              aria-hidden
            />
          </span>
          {activeLabel ? (
            <span
              data-testid="integration-group-time"
              className="shrink-0 text-[10px] leading-4 text-faint tabular-nums"
              title="Last activity"
            >
              {activeLabel}
            </span>
          ) : null}
        </span>
      </button>
      {expanded ? (
        <div
          id={listId}
          data-testid="session-integration-children"
          className="ml-[18px] mr-1.5 space-y-0.5 border-l border-strong/70 pl-1.5 pt-0.5"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
