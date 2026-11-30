import { getGithubToken } from '../../agent-settings.js';
import { resolveDataDirRelativePath } from '../../../config.js';
import { fail } from './result.js';
import { formatAgentSdkDisplayName } from '../../../../shared/agent-sdk-display.js';
import {
  gitAuthFromRepo,
  githubApiAvailable,
  isLocalRepo,
} from '../../../../shared/repo-origin.js';
import {
  isSessionAccessibleUnderRepoRestriction,
  resolveAllowedRepoIdsForSession,
} from './integration-repo-access.js';

/**
 * Context shared by repo-session MCP tools (git, PR, tasks, config, etc.).
 */
export function createSessionAgentContext(
  session,
  app,
  { slackApps = [], telegramIntegrations = [], callerAgent = null } = {}
) {
  const db = app.get('db');
  let sessionRef = session;

  const getSession = async () => {
    const row = await db('sessions').where({ id: sessionRef.id }).first();
    if (row) {
      sessionRef = row;
      return row;
    }
    return sessionRef;
  };

  const getUser = async () => app.service('users').get(sessionRef.user_id, {});

  const getToken = async () => {
    const user = await getUser();
    return getGithubToken(user);
  };

  /** e.g. "Pi glm-5.3-flash" — agent identity wherever Baguette posts on a user's behalf. */
  const describeAgent = (s) => {
    const agentName = formatAgentSdkDisplayName(s?.agent_sdk);
    const modelId = (() => {
      const m = s?.model;
      if (!m) return null;
      try {
        const parsed = JSON.parse(m);
        if (parsed?.id) return parsed.id;
      } catch {
        /* not JSON */
      }
      return m;
    })();
    return modelId ? `${agentName} ${modelId}` : agentName;
  };

  const withSessionHeader = (body, s) => {
    const sessionId = s?.id;
    return `*Posted by baguette - ${describeAgent(s)}, session ${sessionId}:*\n\n${body}`;
  };

  const getRepo = async () => {
    const s = await getSession();
    if (!s.repo_id) return null;
    return db('repos').where({ id: s.repo_id }).first();
  };

  /** Repo row for an explicit target session (null when it has no linked repo). */
  const getRepoForSession = async (targetSession) => {
    if (!targetSession?.repo_id) return null;
    return db('repos').where({ id: targetSession.repo_id }).first();
  };

  /**
   * Resolve the session a read-only PR / GitHub tool should inspect: the caller's own
   * session by default, or another session owned by the same user when `sessionId`
   * is passed. Global sessions carry no repo/PR state, so they are rejected as a
   * target — and a global caller must pass a `session_id` explicitly.
   */
  const resolveReadTargetSession = async (sessionId) => {
    if (sessionId == null) {
      const own = await getSession();
      if (own?.is_global) {
        return {
          session: null,
          error: 'This is a global session — pass session_id of a repo session to inspect.',
        };
      }
      return { session: own, error: null };
    }
    const target = await db('sessions').where({ id: sessionId }).first();
    if (!target || String(target.user_id) !== String(sessionRef.user_id)) {
      return { session: null, error: 'Session not found' };
    }
    if (target.is_global) {
      return { session: null, error: 'Global sessions do not have pull requests.' };
    }
    if (sessionRef.integration_id != null) {
      const allowedRepoIds = await resolveAllowedRepoIdsForSession(db, sessionRef);
      if (!isSessionAccessibleUnderRepoRestriction(allowedRepoIds, target, sessionRef)) {
        return { session: null, error: 'Session not found' };
      }
    }
    return { session: target, error: null };
  };

  const getGitAuth = async () => {
    const [repo, user] = await Promise.all([getRepo(), getUser()]);
    return gitAuthFromRepo(repo, {
      token: getGithubToken(user),
      userId: user?.id ?? sessionRef.user_id,
    });
  };

  /** Origin present, or access_mode github — git push/pull/fetch. */
  const requireRemoteRepo = async () => {
    const repo = await getRepo();
    if (!isLocalRepo(repo)) return null;
    return fail('This repository has no remote. Push, pull, and fetch are unavailable.');
  };

  /** App token or PAT and a github.com origin — PR / GitHub API tools. */
  const requireGitHubApi = async () => {
    const [repo, token] = await Promise.all([getRepo(), getToken()]);
    if (githubApiAvailable({ token, origin: repo?.origin })) return null;
    return fail(
      'GitHub API is not available for this repository. PR features require a GitHub token and a github.com remote.'
    );
  };

  /** Same availability check, for the repo of an explicit target session. */
  const requireGitHubApiForSession = async (targetSession) => {
    const [repo, token] = await Promise.all([getRepoForSession(targetSession), getToken()]);
    if (githubApiAvailable({ token, origin: repo?.origin })) return null;
    return fail(
      'GitHub API is not available for this repository. PR features require a GitHub token and a github.com remote.'
    );
  };

  const requireGitHubRepo = requireGitHubApi;

  const patchSession = async (data) => {
    const updated = await app
      .service('sessions')
      .patch(sessionRef.id, data, { provider: undefined, user: { id: sessionRef.user_id } });
    sessionRef = { ...sessionRef, ...updated };
  };

  const parentAbsoluteSessionPath = resolveDataDirRelativePath(sessionRef.session_path) || '';
  let absoluteSessionPath = parentAbsoluteSessionPath;
  if (callerAgent?.worktree_path) {
    const isolated = resolveDataDirRelativePath(callerAgent.worktree_path);
    if (isolated) absoluteSessionPath = isolated;
  }
  const baseBranch = sessionRef.base_branch;

  return {
    app,
    db,
    get session() {
      return sessionRef;
    },
    get userId() {
      return sessionRef.user_id;
    },
    callerAgent,
    slackApps,
    telegramIntegrations,
    getSession,
    getToken,
    getGitAuth,
    describeAgent,
    withSessionHeader,
    getRepo,
    getRepoForSession,
    resolveReadTargetSession,
    requireRemoteRepo,
    requireGitHubApi,
    requireGitHubApiForSession,
    requireGitHubRepo,
    patchSession,
    absoluteSessionPath,
    parentAbsoluteSessionPath,
    baseBranch,
  };
}
