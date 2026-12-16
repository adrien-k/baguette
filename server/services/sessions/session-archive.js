import { ARCHIVED_STATUS, ARCHIVING_STATUS, PROVISIONING_STATUS } from './session-status.js';
import { unstickProvisioningSessionRow } from './session-lifecycle.js';
import { withoutShortId } from './session-row.js';
import fs from 'fs/promises';
import { NotFound, BadRequest } from 'feathers/errors';

import { syncTelegramTopicClosedState } from '../telegram-turn-fallback.js';
import {
  loadBaguetteConfig,
  getScriptBlock,
  resolveConfigSessionBlock,
} from '../baguette-config.js';
import {
  removeWorktree,
  closePR,
  createWorktree,
  configureWorktreeGitIdentity,
  resolveRestoreWorktreeBranches,
} from '../github.js';
import { removeSlackFileDirs, slackFilesDir, slackSessionFilesDir } from '../slack/slack-files.js';
import { trimSessionMessagesForArchive } from '../session-archive.js';

import logger from '../../logger.js';

import { DATA_DIR, resolveRepoPath, resolveDataDirRelativePath } from '../../config.js';
import { getAgentServiceForAgent, getAgentServiceForSession } from '../agent-session-routing.js';

import { isGlobalSession } from '../../../shared/session-scope.js';

import {
  removeIntegrationSessionWorkspace,
  syncIntegrationSessionWorkspace,
} from '../integration-workspace.js';
import { gitAuthFromRepo } from '../../../shared/repo-origin.js';

import { deleteAllSessionImagesForArchive } from '../feathers/session-images.service.js';
import { deleteAllSessionFilesForArchive } from '../feathers/session-files.service.js';
import { removeGlobalSessionHome } from '../global-agent-workspace.js';

import { teardownSubagentWorktreesForSessionArchive } from '../subagent-worktree.js';

import {
  builderChatActiveKey,
  getPrimaryBuilderAgent,
  listAgentsForSession,
  getReviewerAgent,
} from '../agents-db.js';

import { notifyAgentStopped, setAgentTurnTerminal } from '../agent-turn-patch.js';
import { getReviewAgentTurn } from '../review-agent-turn.js';

import path from 'path';

import { getGithubToken } from '../agent-settings.js';

import { removeSessionDockerResources } from '../docker-session.js';

import { sessionMessageIdentity } from '../feathers/message-create-fields.js';

import { queryFlagEnabled } from '../../../shared/session-list-query.js';

export async function removeByRepoId(service, repoId, params) {
  const db = service.app.get('db');
  let query = db('sessions').where({ repo_id: repoId }).whereNull('archived_at');
  const scopedUserId = params?.user?.id;
  if (scopedUserId != null) {
    query = query.where({ user_id: scopedUserId });
  }
  const sessions = await query;
  for (const session of sessions) {
    await service.archive(session.id, params);
  }
}

export async function archive(service, data, params = {}) {
  const id = params.resolvedSession?.id ?? data?.id ?? data;
  let session = params.resolvedSession;
  if (!session) {
    const query = service.options.Model('sessions').where({ id });
    if (params?.provider) {
      query.where({ user_id: params?.user?.id });
    }
    session = await query.first();
    if (!session) throw new NotFound('Session not found');
  }
  if (session.archived_at) throw new BadRequest('Session already archived');
  if (session.status === PROVISIONING_STATUS) {
    service._provisioningAbortSessionIds.add(id);
    await unstickProvisioningSessionRow(service.app, id);
    session = await service._getSessionRow(id, params);
    if (!session) throw new NotFound('Session not found');
    if (session.archived_at) throw new BadRequest('Session already archived');
  }
  if (service._archivePendingSessionIds.has(id)) {
    throw new BadRequest('Session is already being archived');
  }

  service._archivePendingSessionIds.add(id);
  try {
    await service._maybeCloseDraftPrOnArchive(session, params);

    if (session.status !== ARCHIVING_STATUS) {
      session = await service.app
        .service('sessions')
        .patch(
          id,
          { status: ARCHIVING_STATUS },
          { provider: undefined, user: { id: session.user_id } }
        );
    }

    await service._stopAllBuilderAgents(session);
    await service._stopReviewer(session);
    await service._runCleanupAndFinalize(session);
    const archived = await service.options.Model('sessions').where({ id }).first();
    if (!params?.skipTelegramTopicSync) {
      void syncTelegramTopicClosedState(service.app, archived, { closed: true }).catch(() => {});
    }
    return archived;
  } finally {
    service._provisioningAbortSessionIds.delete(id);
    service._archivePendingSessionIds.delete(id);
  }
}

export async function _maybeCloseDraftPrOnArchive(service, session, params) {
  if (!queryFlagEnabled(params?.query?.close_pr)) return;
  if (!session.pr_number) throw new BadRequest('No pull request to close');
  if (session.pr_status !== 'draft') {
    throw new BadRequest('Only draft pull requests can be closed when archiving');
  }
  const user = await service.app.service('users').get(session.user_id, {});
  const token = getGithubToken(user);
  if (!token) throw new BadRequest('No GitHub token configured');
  await closePR(token, session.repo_full_name, session.pr_number);
  await service.app
    .service('sessions')
    .patch(
      session.id,
      { pr_status: 'closed' },
      { provider: undefined, user: { id: session.user_id } }
    );
}

export async function _runCleanupAndFinalize(service, session) {
  if (session.session_path) {
    const baguetteConfig = await loadBaguetteConfig(session.session_path);
    const cleanupCommand = getScriptBlock(resolveConfigSessionBlock(baguetteConfig).cleanup);
    if (cleanupCommand) {
      try {
        await service.app.service('tasks').create(
          {
            session_id: session.id,
            command: cleanupCommand,
            label: 'baguette:cleanup',
            skipInit: true,
            // Infrastructure, not agent-owned: a concurrent stop-turn must not
            // kill the cleanup before it finalizes session removal.
            origin: 'user',
            onExit: async () => {
              try {
                await service._finalizeRemoval(session.id);
              } catch (err) {
                logger.error(err, 'session deletion error after cleanup');
              }
            },
          },
          { user: { id: session.user_id } }
        );
        return;
      } catch (err) {
        logger.error(err, 'session.cleanup task error');
      }
    }
  }
  await service._finalizeRemoval(session.id);
}

/** Deletes the Slack files saved for a session (a global session's attachments included). */
export async function _removeSlackFiles(service, session) {
  try {
    const dirs = [slackSessionFilesDir(session.id)];
    if (session.integration_id) {
      const threads = await service.app
        .get('db')('integration_threads')
        .where({ session_id: session.id })
        .select('external_chat_id', 'external_thread_id');
      for (const { external_chat_id, external_thread_id } of threads) {
        dirs.push(
          slackFilesDir(
            session.integration_id,
            session.user_id,
            external_chat_id,
            external_thread_id
          )
        );
      }
    }
    await removeSlackFileDirs(dirs);
  } catch (err) {
    logger.warn({ err: err.message, sessionId: session.id }, 'Failed to remove Slack files');
  }
}

export async function _finalizeRemoval(service, sessionId) {
  const db = service.app.get('db');
  const session = await db('sessions').where({ id: sessionId }).first();
  const repo = session?.repo_id ? await db('repos').where({ id: session.repo_id }).first() : null;
  try {
    await deleteAllSessionImagesForArchive(service.app, sessionId);
  } catch (err) {
    logger.warn(
      { err: err?.message, sessionId },
      'Failed to remove session images while archiving'
    );
  }
  try {
    await deleteAllSessionFilesForArchive(service.app, sessionId);
  } catch (err) {
    logger.warn({ err: err?.message, sessionId }, 'Failed to remove session files while archiving');
  }
  const messages = service.app.services?.messages ? service.app.service('messages') : null;
  if (typeof messages?.trimForArchive === 'function') {
    await messages.trimForArchive(sessionId);
  } else {
    await trimSessionMessagesForArchive(db, sessionId);
  }
  if (isGlobalSession(session)) {
    await removeIntegrationSessionWorkspace(session);
  } else {
    await teardownSubagentWorktreesForSessionArchive(service.app, sessionId, session, repo);
    await removeWorktree(session, repo, { keepLocalBranch: true });
  }
  await removeGlobalSessionHome(session);
  service.app.service('tasks').deleteSessionTasks(sessionId);
  if (session?.short_id) {
    await removeSessionDockerResources(session.short_id).catch((err) =>
      logger.warn({ err: err.message, sessionId }, 'Failed to remove session docker volume')
    );
  }
  await service._removeSlackFiles(session);
  await service._deleteStrongLoopsTiedToSession(sessionId);
  const archivedAt = new Date().toISOString();
  // Only mark archived after the worktree is gone so a later create cannot
  // reuse the branch while files are still on disk.
  await db('sessions')
    .where({ id: sessionId })
    .whereNull('archived_at')
    .update({ archived_at: archivedAt, session_path: null, status: ARCHIVED_STATUS });
  const updated = await db('sessions').where({ id: sessionId }).first();
  service.emit('patched', withoutShortId(updated));
}

/**
 * Strong (session-created) loops live and die with that session. Weak loops stay
 * so the next run can start a replacement session.
 */
export async function _deleteStrongLoopsTiedToSession(service, sessionId) {
  const db = service.app.get('db');
  const tied = await db('loops')
    .where({ session_id: sessionId, created_from_session: true })
    .select('id', 'user_id');
  if (!tied.length) return;
  const loopsService = service.app.services?.loops;
  for (const loop of tied) {
    if (loopsService) {
      await service.app.service('loops').remove(loop.id, { user: { id: loop.user_id } });
    } else {
      await db('loops').where({ id: loop.id }).del();
    }
  }
}

export async function _stopAllBuilderAgents(service, session, { notifyWatchers = false } = {}) {
  const db = service.app.get('db');
  const agents = await listAgentsForSession(db, session.id);
  // Session stop halts every agent here together. In-session observers (the parent
  // of a subagent) are part of that stop, so waking them would undo it. External
  // watchers still get a ping. Archive passes notifyWatchers false.
  const excludeObserverAgentIds = notifyWatchers ? agents.map((row) => row.id) : [];
  for (const agent of agents) {
    if (agent.agent_type !== 'builder' && agent.agent_type !== 'subagent') continue;
    const active = agent.status === 'running' || agent.status === 'approval';
    try {
      if (agent.is_primary) {
        const svc = await getAgentServiceForSession(service.app, session);
        await svc.stopSession(session.id);
      } else if (active) {
        const svc = await getAgentServiceForAgent(service.app, agent);
        const activeKey = builderChatActiveKey(agent);
        if (typeof svc.stopTurn === 'function') {
          await svc.stopTurn(activeKey);
        } else if (typeof svc.stopSession === 'function') {
          await svc.stopSession(activeKey);
        }
      }
    } catch (err) {
      logger.warn(
        { sessionId: session.id, agentId: agent.id, err: err.message },
        'Failed to stop builder agent on session teardown'
      );
    }
    if (active) {
      await setAgentTurnTerminal(service.app, agent, session.user_id, 'stopped');
      if (notifyWatchers) {
        await notifyAgentStopped(service.app, agent, session.user_id, { excludeObserverAgentIds });
      }
    }
  }
}

export async function _stopReviewer(service, session) {
  const reviewTurn = getReviewAgentTurn(service.app);
  if (!reviewTurn) return;
  const reviewer = await getReviewerAgent(service.app.get('db'), session.id);
  if (!reviewer || (reviewer.status !== 'running' && reviewer.status !== 'approval')) return;
  try {
    await reviewTurn.stopReviewerAgent(session, reviewer);
  } catch (err) {
    logger.warn(
      { sessionId: session.id, err: err.message },
      'Failed to stop session reviewer on archive'
    );
  }
}

export async function stop(service, data, params) {
  const session = params.resolvedSession;
  const wasProvisioning = session.status === PROVISIONING_STATUS;
  if (wasProvisioning) {
    // Cancel in-flight setup like archive does, so it can neither fail the
    // session afterwards (status 'failed') nor dispatch turns post-stop.
    service._provisioningAbortSessionIds.add(session.id);
    await unstickProvisioningSessionRow(service.app, session.id);
  }
  await service._stopAllBuilderAgents(session, { notifyWatchers: true });
  const builder = await getPrimaryBuilderAgent(service.app.get('db'), session.id);
  if (builder) {
    await setAgentTurnTerminal(service.app, builder, session.user_id, 'stopped');
  }
  await service.app
    .service('sessions')
    .patch(session.id, { status: 'stopped' }, { user: { id: session.user_id } });
  return { ok: true };
}

export async function restore(service, data, params) {
  const session = params.resolvedSession;
  if (!session.archived_at) {
    throw new BadRequest('Can only restore archived sessions');
  }

  const db = service.app.get('db');

  // Check if worktree still exists
  const resolvedPath = session.session_path
    ? resolveDataDirRelativePath(session.session_path)
    : null;
  const worktreeExists = resolvedPath
    ? await fs
        .access(resolvedPath)
        .then(() => true)
        .catch(() => false)
    : false;

  const dbUpdate = { archived_at: null, status: 'stopped' };

  if (isGlobalSession(session)) {
    if (session.integration_id != null) {
      const workspace = await syncIntegrationSessionWorkspace(db, session);
      dbUpdate.session_path = workspace.relativePath;
    } else {
      dbUpdate.session_path = 'repos';
    }
  } else if (!worktreeExists) {
    const repo = session.repo_id ? await db('repos').where({ id: session.repo_id }).first() : null;
    if (!repo) throw new BadRequest('Session has no associated repository');
    const user = await service.app.service('users').get(session.user_id, {});
    const auth = gitAuthFromRepo(repo, {
      token: getGithubToken(user),
      userId: user?.id,
    });
    if (auth.mode === 'github' && !auth.token) {
      throw new BadRequest('No GitHub token configured');
    }

    const { branch, localBranch } = await resolveRestoreWorktreeBranches(
      resolveRepoPath(repo),
      session
    );
    if (!branch || !localBranch) throw new BadRequest('Session has no branch to restore to');

    const { worktreePath: absoluteWorktreePath } = await createWorktree(
      repo,
      branch,
      session.short_id,
      auth,
      { localBranch, baseBranch: session.base_branch }
    );
    dbUpdate.local_branch = localBranch;
    await configureWorktreeGitIdentity(absoluteWorktreePath, user);
    dbUpdate.session_path = path.relative(DATA_DIR, absoluteWorktreePath);
  }

  await db('sessions').where({ id: session.id }).update(dbUpdate);

  const restoreBuilder = await getPrimaryBuilderAgent(db, session.id);
  if (restoreBuilder) {
    await service.app.service('messages').create(
      {
        session_id: session.id,
        type: 'system',
        subtype: 'status',
        message_json: JSON.stringify({
          type: 'system',
          subtype: 'status',
          status: worktreeExists ? 'Session restored' : 'Session restored — worktree recreated',
        }),
        ...sessionMessageIdentity(restoreBuilder),
      },
      { user: { id: session.user_id } }
    );
  }

  const updated = await db('sessions').where({ id: session.id }).first();
  service.emit('patched', withoutShortId(updated));
  void syncTelegramTopicClosedState(service.app, updated, { closed: false }).catch(() => {});

  return { ok: true };
}

export async function remove(service, id, params = {}) {
  const query = service.options.Model('sessions').where({ id });
  if (params?.provider) {
    query.where({ user_id: params?.user?.id });
  }
  const session = await query.first();
  if (!session) throw new NotFound('Session not found');
  if (!session.archived_at) {
    throw new BadRequest('Archive the session before deleting it permanently');
  }
  if (session.status === ARCHIVING_STATUS) {
    throw new BadRequest('Session is still archiving');
  }

  const db = service.app.get('db');
  const sessionId = session.id;
  const agentIds = await db('agents').where({ session_id: sessionId }).pluck('id');

  await db.transaction(async (trx) => {
    if (agentIds.length) {
      await trx('usage').whereIn('agent_id', agentIds).update({ agent_id: null });
    }
    await trx('usage').where({ session_id: sessionId }).update({ session_id: null });
    await trx('queued_messages').where({ session_id: sessionId }).delete();
    await trx('session_user_state').where({ session_id: sessionId }).delete();
    await trx('session_messages').where({ session_id: sessionId }).delete();
    await trx('session_issues').where({ session_id: sessionId }).delete();
    await trx('session_todos').where({ session_id: sessionId }).delete();
    await trx('session_plans').where({ session_id: sessionId }).delete();
    await trx('agents').where({ session_id: sessionId }).delete();
    await trx('loops').where({ session_id: sessionId }).update({ session_id: null });
    await trx('loops').where({ last_session_id: sessionId }).update({ last_session_id: null });
    await trx('sessions').where({ id: sessionId }).delete();
  });

  service.app.service('tasks').deleteSessionTasks(sessionId);
  service.resetUsageTotals(sessionId);

  service.emit('removed', { id: sessionId });
  return { ok: true, id: sessionId };
}
