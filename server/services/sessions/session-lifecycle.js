import { sanitizeBranchName, taskBranchForShortId } from './session-branch.js';
import { ARCHIVED_STATUS, ARCHIVING_STATUS, PROVISIONING_STATUS } from './session-status.js';
import { withHasWebserver } from './session-preview.js';
import { withoutShortId } from './session-row.js';
import { mergeSessionAgentFields } from './session-agent-fields.js';
import { execFile } from 'child_process';
import { promisify } from 'util';

import { BadRequest } from 'feathers/errors';

import {
  removeWorktree,
  createWorktree,
  configureWorktreeGitIdentity,
  uniqueLocalBranch,
  trySetBranchUpstream,
  getOpenPR,
  splitPrBody,
} from '../github.js';

import logger from '../../logger.js';

import { DATA_DIR } from '../../config.js';
import { getAgentServiceForSession } from '../agent-session-routing.js';
import { getUtilityModelService } from '../utility-model.js';
import { completeSessionMetadata } from '../session-metadata.js';

import { isGlobalSession } from '../../../shared/session-scope.js';

import {
  removeIntegrationSessionWorkspace,
  syncIntegrationSessionWorkspace,
} from '../integration-workspace.js';
import { removeGlobalSessionHome } from '../global-agent-workspace.js';
import { gitAuthFromRepo } from '../../../shared/repo-origin.js';

import { getPrimaryBuilderAgent, listAgentsForSession } from '../agents-db.js';
import { persistInitialFilesAsSessionFiles } from '../session-file-from-message.js';

import path from 'path';

import { getGithubToken } from '../agent-settings.js';

import { buildSystemPromptAppend } from '../session-prompt.js';

import { buildLoopUserMessageJson } from '../../../shared/loop-user-message.js';
import {
  buildUserTurnMessageJson,
  sessionMessageIdentity,
} from '../feathers/message-create-fields.js';

const execFileAsync = promisify(execFile);

export function _trackProvisioning(service, sessionId, promise) {
  service._provisioningBySessionId.set(sessionId, promise);
  promise.finally(() => {
    if (service._provisioningBySessionId.get(sessionId) === promise) {
      service._provisioningBySessionId.delete(sessionId);
    }
    // The provisioning-abort registration must live exactly as long as the job:
    // archive/stop add it to cancel in-flight setup, and the settled job clears it.
    service._provisioningAbortSessionIds.delete(sessionId);
  });
}

export async function _awaitProvisioning(service, sessionId) {
  const pending = service._provisioningBySessionId.get(sessionId);
  if (pending) await pending.catch(() => {});
}

export async function _getSessionRow(service, id, params) {
  const query = service.options.Model('sessions').where({ id });
  if (params?.provider) {
    query.where({ user_id: params?.user?.id });
  }
  return query.first();
}

function hasInitialPrompt(prompt) {
  return typeof prompt === 'string' && prompt.trim().length > 0;
}

function loopPresetLabel(session) {
  return session.loop_id != null && session.label?.trim();
}

function defaultSessionLabelWithoutPrompt(sessionId) {
  return `New session #${sessionId}`;
}

/**
 * Generate the session label + branch name for provisioning. The user's utility
 * model (Settings → Agent) wins when configured — naming is a small job that should
 * not pay for, or depend on, the session's builder model. Without one the primary
 * builder's SDK and session model generate the completion as before. The label and
 * branch slug are derived from one shared title prompt (services/session-metadata.js).
 */
async function generateSessionMetadataForProvisioning(app, session, user) {
  const utility = await getUtilityModelService(app, user?.id);
  if (utility) {
    return completeSessionMetadata(utility.service, {
      taskPrompt: session.initial_prompt,
      userId: user?.id ?? null,
      agentConfigId: utility.agent_config_id,
      model: utility.model,
      modelParams: utility.model_params,
      shortId: session.short_id,
    });
  }
  const builderService = await getAgentServiceForSession(app, session);
  return completeSessionMetadata(builderService, {
    taskPrompt: session.initial_prompt,
    userId: user?.id ?? null,
    agentConfigId: session.agent_config_id ?? null,
    model: session.model ?? null,
    modelParams: session.model_params ?? null,
    shortId: session.short_id,
  });
}

async function provisionGlobalSession(app, session, params) {
  const userParams = { provider: undefined, user: params.user };
  let sessionPath = 'repos';
  if (session.integration_id != null) {
    const workspace = await syncIntegrationSessionWorkspace(app.get('db'), {
      ...session,
      is_global: true,
    });
    sessionPath = workspace.relativePath;
  }
  const patch = {
    session_path: sessionPath,
    auto_push: false,
    is_global: true,
  };
  if (params.label) {
    patch.label = params.label;
  } else if (hasInitialPrompt(session.initial_prompt)) {
    if (loopPresetLabel(session)) {
      patch.label = session.label;
    } else {
      try {
        const result = await generateSessionMetadataForProvisioning(app, session, params.user);
        if (result.label) patch.label = result.label;
      } catch (err) {
        logger.error(err, 'Metadata generation error (non-fatal)');
      }
      if (!patch.label) patch.label = 'Global session';
    }
  } else {
    patch.label = defaultSessionLabelWithoutPrompt(session.id);
  }
  return await app.service('sessions').patch(session.id, patch, userParams);
}

async function provisionSessionEnvironment(app, session, params) {
  if (isGlobalSession(session) || !session.repo_full_name) {
    return provisionGlobalSession(app, session, params);
  }

  const { user, createNewBranch, requestedBranchName } = params;
  const continueExistingBranch = !createNewBranch;
  const { repo_full_name: repoFullName, base_branch: baseBranch, short_id: shortId } = session;
  if (!repoFullName) return session;

  const db = app.get('db');
  const token = getGithubToken(user);
  const repo = await db('repos').where({ full_name: repoFullName }).first();
  if (!repo) throw new BadRequest(`Repository "${repoFullName}" is not registered`);
  const auth = gitAuthFromRepo(repo, { token, userId: user?.id });

  const userParams = { provider: undefined, user, _skipPrMetadataTouch: true };
  let patch = {};

  if (continueExistingBranch) {
    const workingBranch = baseBranch;
    const defaultForDiff = repo.default_branch || 'main';
    let openPr = null;
    try {
      openPr = await getOpenPR(token, repoFullName, workingBranch);
    } catch (err) {
      logger.error(err, 'getOpenPR during continue-existing-branch session (non-fatal)');
    }
    const baseBranchForWorktree = openPr?.base_ref ?? defaultForDiff;

    const localBranch =
      session.local_branch || uniqueLocalBranch(workingBranch, shortId) || workingBranch;
    const { worktreePath: absoluteWorktreePath } = await createWorktree(
      repo,
      workingBranch,
      shortId,
      auth,
      { localBranch, baseBranch: baseBranchForWorktree }
    );
    await configureWorktreeGitIdentity(absoluteWorktreePath, user);
    patch = {
      session_path: path.relative(DATA_DIR, absoluteWorktreePath),
      local_branch: localBranch,
      remote_branch: workingBranch,
    };

    const presetLabel = loopPresetLabel(session);
    if (openPr) {
      Object.assign(patch, {
        base_branch: openPr.base_ref,
        pr_url: openPr.html_url,
        pr_number: openPr.number,
        pr_status: openPr.draft ? 'draft' : 'open',
        label: presetLabel ? session.label : openPr.title,
        pr_description: openPr.body == null ? null : splitPrBody(openPr.body).baguetteContent,
      });
    } else {
      patch.base_branch = defaultForDiff;
      patch.label = presetLabel ? session.label : `Continuing: ${workingBranch}`;
    }
  } else {
    const { worktreePath: absoluteWorktreePath } = await createWorktree(
      repo,
      baseBranch,
      shortId,
      auth
    );
    await configureWorktreeGitIdentity(absoluteWorktreePath, user);
    patch.session_path = path.relative(DATA_DIR, absoluteWorktreePath);

    const branchPrefix = user?.branch_prefix ?? '';
    const fallbackBranch = taskBranchForShortId(branchPrefix, shortId);
    let remoteName =
      session.remote_branch || sanitizeBranchName(requestedBranchName, fallbackBranch);
    if (params.label) {
      patch.label = params.label;
      if (!requestedBranchName && !session.remote_branch) {
        remoteName = fallbackBranch;
      }
    } else if (hasInitialPrompt(session.initial_prompt)) {
      if (loopPresetLabel(session)) {
        patch.label = session.label;
        if (!requestedBranchName && !session.remote_branch) {
          remoteName = fallbackBranch;
        }
      } else {
        try {
          const result = await generateSessionMetadataForProvisioning(app, session, user);
          if (result.label) patch.label = result.label;
          if (!requestedBranchName && !session.remote_branch) {
            remoteName = result.branchName ? `${branchPrefix}${result.branchName}` : fallbackBranch;
          }
        } catch (err) {
          logger.error(err, 'Metadata generation error (non-fatal)');
        }
      }
    } else {
      patch.label = defaultSessionLabelWithoutPrompt(session.id);
      if (!requestedBranchName && !session.remote_branch) {
        remoteName = fallbackBranch;
      }
    }
    let localBranch = session.local_branch || uniqueLocalBranch(remoteName, shortId) || remoteName;
    try {
      await execFileAsync('git', ['checkout', '-b', localBranch], {
        cwd: absoluteWorktreePath,
        stdio: 'pipe',
      });
    } catch {
      remoteName = fallbackBranch;
      localBranch = uniqueLocalBranch(fallbackBranch, shortId) || fallbackBranch;
      await execFileAsync('git', ['checkout', '-b', localBranch], {
        cwd: absoluteWorktreePath,
        stdio: 'pipe',
      });
    }
    await trySetBranchUpstream(absoluteWorktreePath, localBranch, remoteName);
    patch.local_branch = localBranch;
    patch.remote_branch = remoteName;
  }

  await throwIfProvisioningCancelled(app, session, repo);
  return await app.service('sessions').patch(session.id, patch, userParams);
}

async function throwIfProvisioningCancelled(app, session, repo) {
  const db = app.get('db');
  const row = await db('sessions').where({ id: session.id }).first();
  const cancelled =
    app.service('sessions')._provisioningAbortSessionIds.has(session.id) ||
    row?.archived_at ||
    row?.status === ARCHIVING_STATUS ||
    row?.status === ARCHIVED_STATUS;
  if (!cancelled) return;
  await removeWorktree(session, repo).catch((err) =>
    logger.warn({ err, sessionId: session.id }, 'Failed to remove worktree after setup cancel')
  );
  throw new Error('Session setup cancelled');
}

async function finalizeSessionAfterProvision(app, session, params) {
  const db = app.get('db');
  const row = await db('sessions').where({ id: session.id }).first();
  const sessionsService = app.service('sessions');
  if (
    sessionsService._provisioningAbortSessionIds.has(session.id) ||
    row?.archived_at ||
    row?.status === ARCHIVING_STATUS ||
    row?.status === ARCHIVED_STATUS
  ) {
    return session;
  }
  const enriched = await withHasWebserver(session);
  const promptContext = {
    app,
    result: enriched,
    params: {
      user: params.user,
      initialFiles: params.initialFiles,
      initialMessageMeta: params.initialMessageMeta,
    },
  };
  await persistSystemPrompt(promptContext);
  const createdInitialTurn =
    hasInitialPrompt(enriched.initial_prompt) ||
    (Array.isArray(params.initialFiles) && params.initialFiles.length > 0);
  await createFirstMessage(promptContext);
  // When there is no initial prompt, messages sent during provisioning were queued;
  // flush the oldest now that the worktree exists. If we already created the first
  // user message from initial_prompt, wait for that turn to finish (onTurnComplete).
  if (!createdInitialTurn) {
    const agents = await listAgentsForSession(db, session.id);
    for (const agent of agents) {
      if (agent.agent_type !== 'builder' && agent.agent_type !== 'subagent') continue;
      await app.service('sessions').flushNextQueuedTurn(session.id, agent.id);
    }
  }
  const latest = await db('sessions').where({ id: session.id }).first();
  if (latest?.status === PROVISIONING_STATUS) {
    await app
      .service('sessions')
      .patch(session.id, { status: 'stopped' }, { provider: undefined, user: params.user });
  }
}

/** Direct DB update so setup failure clears `provisioning` even when Feathers patch fails. */
async function markSessionSetupFailed(app, sessionId) {
  const db = app.get('db');
  // Only a still-provisioning row may become 'failed': a user stop ('stopped') or an
  // in-flight archive ('archiving') must never be clobbered by a late setup error.
  try {
    await db('sessions')
      .where({ id: sessionId, status: PROVISIONING_STATUS })
      .update({ status: 'failed', session_path: null });
  } catch {
    await db('sessions')
      .where({ id: sessionId, status: PROVISIONING_STATUS })
      .update({ status: 'failed' });
  }
  const updated = await db('sessions').where({ id: sessionId }).first();
  if (updated) app.service('sessions').emit('patched', withoutShortId(updated));
}

/** Row still `provisioning` after the in-memory job ended — unblock archive / UI. */
export async function unstickProvisioningSessionRow(app, sessionId) {
  const db = app.get('db');
  try {
    await db('sessions').where({ id: sessionId, status: PROVISIONING_STATUS }).update({
      status: 'stopped',
    });
  } catch (err) {
    logger.error({ err, sessionId }, 'Failed to unstick provisioning session status');
  }
  const updated = await db('sessions').where({ id: sessionId }).first();
  if (updated) app.service('sessions').emit('patched', withoutShortId(updated));
}

export async function failSessionProvisioning(app, sessionId, user, err) {
  logger.error({ err, sessionId }, 'Session provisioning failed');
  const userParams = { provider: undefined, user };
  const message = err?.message || 'Session setup failed';
  const db = app.get('db');
  const sessionsService = app.service('sessions');
  const aborted = sessionsService._provisioningAbortSessionIds.has(sessionId);
  try {
    const session = await db('sessions').where({ id: sessionId }).first();
    if (session && !session.archived_at) {
      if (isGlobalSession(session)) {
        await removeIntegrationSessionWorkspace(session);
        await removeGlobalSessionHome(session);
      } else {
        const repo = session.repo_id
          ? await db('repos').where({ id: session.repo_id }).first()
          : null;
        await removeWorktree(session, repo).catch((rmErr) =>
          logger.warn(
            { err: rmErr, sessionId },
            'Failed to remove worktree after provisioning error'
          )
        );
      }
    }
    if (session && !aborted) {
      const builder = await getPrimaryBuilderAgent(db, sessionId);
      if (builder) {
        await app.service('messages').create(
          {
            session_id: sessionId,
            type: 'system',
            subtype: 'status',
            message_json: JSON.stringify({
              type: 'system',
              subtype: 'status',
              status: `Setup failed — ${message}`,
            }),
            ...sessionMessageIdentity(builder),
          },
          userParams
        );
      }
    }
  } catch (patchErr) {
    logger.error(
      { err: patchErr, sessionId },
      'Failed to post setup failure message after provisioning error'
    );
  }
  if (aborted) {
    await unstickProvisioningSessionRow(app, sessionId);
    return;
  }
  try {
    await markSessionSetupFailed(app, sessionId);
  } catch (patchErr) {
    logger.error(
      { err: patchErr, sessionId },
      'Failed to mark session as failed after setup error'
    );
  }
}

export async function scheduleSessionProvisioning(context) {
  const session = context.result;
  if (!session) return context;
  if (!session.repo_full_name && !isGlobalSession(session)) return context;

  const params = {
    user: context.params.user,
    initialFiles: context.params.initialFiles,
    initialMessageMeta: context.params.initialMessageMeta,
    // A title given up front saves the LLM call that would otherwise invent one.
    label: context.params.initialLabel,
    createNewBranch: context.params._createNewBranch ?? true,
    requestedBranchName: context.params._requestedBranchName,
  };

  const run = async () => {
    try {
      const provisioned = await provisionSessionEnvironment(context.app, session, params);
      await finalizeSessionAfterProvision(context.app, provisioned, params);
      return {
        session:
          (await context.app.get('db')('sessions').where({ id: session.id }).first()) ||
          provisioned,
      };
    } catch (err) {
      await failSessionProvisioning(context.app, session.id, params.user, err);
      return { error: err };
    }
  };

  const sessionsService = context.app.service('sessions');
  const promise = run();
  sessionsService._trackProvisioning(session.id, promise);

  // REST/socket clients return as soon as the row exists. Tests and internal
  // callers (loops) still wait so they observe the provisioned session or a thrown error.
  const waitForProvision =
    context.params.syncProvision ?? (!context.params.provider || process.env.VITEST);

  if (waitForProvision) {
    const outcome = await promise;
    if (outcome.error) throw outcome.error;
    if (outcome.session) {
      context.result = outcome.session;
      await mergeSessionAgentFields(context);
    }
  }
  return context;
}

async function persistSystemPrompt(context) {
  const session = context.result;
  if (!session) return context;
  if (!session.repo_full_name && !isGlobalSession(session)) return context;

  const promptAppend = await buildSystemPromptAppend(session, {
    db: context.app.get('db'),
    app: context.app,
  });

  if (!promptAppend) return context;

  const builder = await getPrimaryBuilderAgent(context.app.get('db'), session.id);
  if (!builder) return context;
  await context.app.service('messages').create(
    {
      session_id: session.id,
      type: 'system',
      subtype: 'prompt',
      message_json: JSON.stringify({
        type: 'system',
        subtype: 'prompt',
        content: promptAppend,
      }),
      ...sessionMessageIdentity(builder),
    },
    { provider: undefined, user: context.params.user }
  );
  return context;
}

async function createFirstMessage(context) {
  const session = context.result;
  const initialPrompt = session.initial_prompt;
  const initialFiles = context.params.initialFiles;
  if (!hasInitialPrompt(initialPrompt) && !initialFiles?.length) return context;
  const builder = await getPrimaryBuilderAgent(context.app.get('db'), session.id);
  if (!builder) return context;

  let messageJson;
  let subtype = null;
  if (session.loop_id && !initialFiles?.length) {
    const db = context.app.get('db');
    const loop = await db('loops').where({ id: session.loop_id }).first();
    messageJson = buildLoopUserMessageJson(initialPrompt, {
      title: loop?.name?.trim() || 'Loop run',
    });
    subtype = 'loop';
  } else {
    let content = initialPrompt;
    if (initialFiles?.length) {
      const fileBlocks = await persistInitialFilesAsSessionFiles(
        context.app,
        session.id,
        initialFiles,
        context.params.user
      );
      if (fileBlocks.length) {
        content = hasInitialPrompt(initialPrompt)
          ? [{ type: 'text', text: initialPrompt }, ...fileBlocks]
          : fileBlocks;
      } else if (!hasInitialPrompt(initialPrompt)) {
        return context;
      }
    }
    if (Array.isArray(content)) {
      messageJson = JSON.stringify({
        type: 'user',
        // Where the prompt came from (e.g. Slack), for the chat to show.
        ...context.params.initialMessageMeta,
        content,
      });
    } else {
      messageJson = buildUserTurnMessageJson(content, context.params.initialMessageMeta);
    }
  }

  await context.app.service('messages').create(
    {
      session_id: session.id,
      type: 'user',
      force: true,
      subtype,
      message_json: messageJson,
      ...sessionMessageIdentity(builder),
    },
    { user: context.params.user }
  );
  return context;
}
