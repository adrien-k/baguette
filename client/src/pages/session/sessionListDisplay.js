import { isGlobalSession } from '@baguette/shared/session-scope.js';
import { stripSessionImagePlaceholders } from '@baguette/shared/session-images.js';
import { sessionHasUnreadActivity } from '@baguette/shared/session-unread.js';
import { isAnyAgentAwaitingUser, isAnyAgentRunning } from '../../utils/sessionAgents.js';

export function sessionListPromptPreview(s, maxWords = 12) {
  const prompt = stripSessionImagePlaceholders(
    (s.pr_description?.trim() || s.initial_prompt?.trim()) ?? ''
  );
  if (!prompt) return null;
  const parts = prompt.split(/\s+/);
  if (parts.length <= maxWords) return prompt;
  return `${parts.slice(0, maxWords).join(' ')}…`;
}

export function sessionDisplayTitle(s) {
  if (!s) return 'Session';
  const label = s.label?.trim();
  if (label) return label;
  const preview = sessionListPromptPreview(s);
  if (preview) return preview;
  if (isGlobalSession(s)) return 'Global session';
  if (s.repo_full_name) return s.repo_full_name;
  return 'Session';
}

export function sessionHeaderTitle(session, isMdUp) {
  if (session?.label) return session.label;
  if (isGlobalSession(session)) return 'Global session';
  if (isMdUp && session?.repo_full_name) return session.repo_full_name;
  return 'Session';
}

/**
 * Roll up status, unread state, and latest activity for a grouped integration row.
 */
export function summarizeIntegrationGroup(
  sessions,
  { routeSessionId = null, suppressOpenSessionUnread = false } = {}
) {
  let runningCount = 0;
  let awaitingCount = 0;
  let failedCount = 0;
  let hasUnread = false;
  let allArchived = sessions.length > 0;

  for (const s of sessions) {
    const isArchived = Boolean(s.archived_at);
    if (!isArchived) {
      allArchived = false;
      const isArchiving = s.status === 'archiving';
      if (isArchiving || s.status === 'provisioning' || isAnyAgentRunning(s)) {
        runningCount += 1;
      } else if (isAnyAgentAwaitingUser(s)) {
        awaitingCount += 1;
      } else if (s.status === 'failed' || s.status === 'error') {
        failedCount += 1;
      }
    }
    const suppressThis =
      suppressOpenSessionUnread &&
      routeSessionId != null &&
      String(s.id) === String(routeSessionId);
    if (!suppressThis && sessionHasUnreadActivity(s)) {
      hasUnread = true;
    }
  }

  const latestSession = sessions[0] ?? null;
  const latestActivityAt =
    latestSession?.last_activity_at ??
    latestSession?.updated_at ??
    latestSession?.created_at ??
    null;
  const latestTitle = latestSession ? sessionDisplayTitle(latestSession) : null;

  return {
    count: sessions.length,
    runningCount,
    awaitingCount,
    failedCount,
    hasUnread,
    allArchived,
    latestSession,
    latestActivityAt,
    latestTitle,
  };
}

/**
 * Cluster integration sessions under one group at the first occurrence in the
 * already-sorted list. Non-integration rows stay in place.
 */
export function groupSessionsByIntegration(sessions) {
  const items = [];
  const groupsById = new Map();

  for (const session of sessions) {
    if (session?.integration_id == null) {
      items.push({ type: 'session', session });
      continue;
    }
    const key = String(session.integration_id);
    const existing = groupsById.get(key);
    if (existing) {
      existing.sessions.push(session);
      continue;
    }
    const group = {
      type: 'integration',
      integrationId: session.integration_id,
      sessions: [session],
    };
    groupsById.set(key, group);
    items.push(group);
  }

  return items;
}

export function nextVisibleSession({
  sessions,
  sessionId,
  session,
  repoId,
  fromAllSessions,
  fromSharedWithMe,
}) {
  return sessions.find((s) => {
    if (
      String(s.id) === String(sessionId) ||
      s.archived_at ||
      s.status === 'archiving' ||
      s.status === 'archived'
    )
      return false;
    if (fromAllSessions || fromSharedWithMe) return true;
    if (session?.integration_id != null) {
      return (
        s.integration_id != null && String(s.integration_id) === String(session.integration_id)
      );
    }
    if (isGlobalSession(session)) return isGlobalSession(s);
    const currentRepoId = repoId || session?.repo_id;
    return !currentRepoId || String(s.repo_id) === String(currentRepoId);
  });
}
