import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import logger from '../../../logger.js';
import { stringifyModelParamsForStorage } from '../../../../shared/agent-session-defaults.js';
import { isGlobalSession } from '../../../../shared/session-scope.js';
import { getSdkPlugin } from '../../../agent-sdks/registry.js';
import { ensureBuiltInSdkPluginsRegistered } from '../../../agent-sdks/ensure-builtins-registered.js';
import { loadModelsForSdk } from '../../baguette-models-for-user.js';
import { loadOwnedAgentConfig } from '../../agent-config-resolver.js';
import {
  SUBAGENT_DEFAULT_INHERIT,
  normalizeSubagentDefaultMode,
} from '../../../../shared/subagent-default-mode.js';
import { resolveMcpBuilderModel } from '../../agent-mcp-model-resolver.js';
import { getPrimaryBuilderAgent, insertAgentObserver } from '../../agents-db.js';
import {
  agentCreatedModelClause,
  agentCreatedModelSchemaFields,
} from '../lib/agent-created-model-fields.js';
import { ok, fail, mcpReadOnlyBlocked } from '../lib/result.js';
import { createGlobalSessionModelResolver } from '../../slack/slack-global-session-model.js';
import { isRepoAllowed } from '../lib/integration-repo-access.js';

const CREATE_SESSION_AWAITING_APPROVAL_INSTRUCTION =
  'CreateSession is waiting for user approval. The chat card lists every field, including the resolved model. End your turn now. Do not retry CreateSession. Baguette will message you when the user approves or rejects.';

function integrationTypeOf(session) {
  const raw = session?.integration_context_json;
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? (parsed.type ?? null) : null;
  } catch {
    return null;
  }
}

/** Slack global sessions (and the bot that creates them) inherit the owner's cheap fallback model. */
function isSlackGlobalCaller(callerSession, ctx = {}) {
  if (ctx.integrationId) return true;
  return integrationTypeOf(callerSession) === 'slack';
}

/** In-session agents (repo and global) must be approved. External MCP callers create immediately. */
function createSessionNeedsUserApproval(callerSession) {
  if (callerSession?.id == null) return false;
  return true;
}

/** sessions.create body from the stored approval card. Ignores any extra keys. */
function sessionCreatePayloadFromApproval(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('CreateSession approval is missing its details');
  }
  if (typeof data.initial_prompt !== 'string' || !data.initial_prompt) {
    throw new Error('CreateSession approval is missing initial_prompt');
  }
  if (data.agent_config_id == null || !data.agent_sdk || !data.model) {
    throw new Error('CreateSession approval is missing the resolved model');
  }
  const payload = {
    initial_prompt: data.initial_prompt,
    agent_config_id: data.agent_config_id,
    agent_sdk: data.agent_sdk,
    model: data.model,
  };
  if (data.model_params) payload.model_params = data.model_params;
  if (data.is_global) {
    payload.is_global = true;
    if (data.integration_id != null) {
      payload.integration_id = data.integration_id;
    }
    if (data.integration_context_json != null) {
      payload.integration_context_json = data.integration_context_json;
    }
  } else {
    if (!data.repo_full_name || !data.base_branch) {
      throw new Error('CreateSession approval is missing the repository or base branch');
    }
    payload.repo_full_name = data.repo_full_name;
    payload.base_branch = data.base_branch;
    payload.create_new_branch = data.create_new_branch !== false;
    payload.auto_push = data.auto_push !== false;
    if (data.branch_name) payload.branch_name = data.branch_name;
  }
  if (Array.isArray(data.plugins) && data.plugins.length) payload.plugins = data.plugins;
  if (data.is_shared) payload.is_shared = true;
  return payload;
}

/**
 * Create the session described by an approval card (or an external MCP call).
 * @returns {Promise<{ session: { id: number }, warning: string | null }>}
 */
export async function createApprovedSession(
  app,
  userParams,
  fullUser,
  data,
  {
    callerSession = null,
    callerAgentId = null,
    initialMessageMeta = null,
    initialLabel = null,
  } = {}
) {
  const payload = sessionCreatePayloadFromApproval(data);
  payload.initial_prompt = withParentNote(payload.initial_prompt, callerSession);
  const session = await app.service('sessions').create(payload, {
    ...userParams,
    user: fullUser,
    ...(initialMessageMeta ? { initialMessageMeta } : {}),
    ...(initialLabel ? { initialLabel } : {}),
  });
  let warning = null;
  if (data.notify_parent && isGlobalSession(callerSession) && callerAgentId != null) {
    try {
      const db = app.get('db');
      const observed = await getPrimaryBuilderAgent(db, session.id);
      if (observed) {
        await insertAgentObserver(db, {
          agentId: observed.id,
          observerAgentId: callerAgentId,
        });
      }
    } catch (err) {
      logger.warn(
        { sessionId: session.id, callerAgentId, err: err?.message },
        'Failed to insert CreateSession notify_parent observer row'
      );
      warning = 'Warning: turn-end notifications could not be armed (re-arm with WatchAgent).';
    }
  }
  return { session, warning };
}

/** Merge optional `branch` with `base_branch` for CreateSession (stacked PR follow-ups). */
export function resolveCreateSessionBaseBranch(baseBranch, branch) {
  if (baseBranch && branch && baseBranch !== branch) {
    return { error: 'base_branch and branch must match when both are set.' };
  }
  const resolved = baseBranch ?? branch;
  if (!resolved) {
    return { error: 'base_branch or branch is required unless is_global is true.' };
  }
  return { base_branch: resolved };
}

/**
 * A session started by a session is told who started it, so it can report back or ask a question
 * with CreateAgentMessage (the message arrives labelled with the sending session).
 */
function withParentNote(prompt, callerSession) {
  if (callerSession?.id == null) return prompt;
  return (
    `${prompt}\n\n(Started by session #${callerSession.id}. To report something important or ask ` +
    `a question you need answered, message it with CreateAgentMessage(session_id: ${callerSession.id}); ` +
    'its answer arrives as a new message here.)'
  );
}

function createSessionDescription(mode) {
  return (
    'Only create a session when the user asks. For stacked PRs, pass branch as the parent remote_branch (create_new_branch defaults to true). ' +
    'Pass is_global for a global session and omit repo_id and base_branch. ' +
    'notify_parent true registers the same persistent WatchAgent subscription on the new session’s primary builder (global sessions only) so you wake when that turn finishes or waits for approval — then end your turn. ' +
    'Per-repo sessions generally do not need notify_parent or WatchAgent when creating a new session — omit notify_parent and let the new session run independently. ' +
    'From inside any session (repo or global), the user must approve before the session is created. ' +
    'The result lists every field, including the resolved model. When it returns approval_requested, end your turn and do not retry. ' +
    `${agentCreatedModelClause(mode, 'session')} ` +
    'Use ListBranches for base_branch. Same fields as the dashboard form.'
  );
}

export function createCreateSessionTool(ctx) {
  const {
    app,
    userId,
    userParams,
    user,
    getAllowedRepoIds,
    requireRepoAccess,
    loadRepoWithKeys,
    callerSession,
    callerAgent,
  } = ctx;
  const isSlackGlobalSession = isSlackGlobalCaller(callerSession, ctx);
  // A Slack global session needs no model policy: it uses the owner's default or a cheap fallback
  // (Haiku, Composer), so the preset list of the account cannot block it.
  const mode = isSlackGlobalSession
    ? SUBAGENT_DEFAULT_INHERIT
    : normalizeSubagentDefaultMode(user?.subagent_default_mode);
  const resolveBuilderModel =
    ctx.resolveBuilderModel ??
    (isSlackGlobalSession ? createGlobalSessionModelResolver(app) : resolveMcpBuilderModel);
  return {
    name: 'CreateSession',
    description: createSessionDescription(mode),
    schema: {
      repo_id: z
        .number()
        .int()
        .optional()
        .describe('Repository id from ListRepos (required for repo sessions; omit when is_global)'),
      base_branch: z
        .string()
        .optional()
        .describe('Git branch to branch from (omit when is_global; alias: branch)'),
      branch: z
        .string()
        .optional()
        .describe(
          'Same as base_branch — preferred for stacked PR follow-ups (parent session remote_branch from CurrentSessionInfo)'
        ),
      is_global: z
        .boolean()
        .optional()
        .describe(
          'Start a global coordination session (read-only file access and web fetch; no shell, no file edits, no git/PR write tools)'
        ),
      initial_prompt: z.string().describe('Initial user prompt for the agent'),
      ...agentCreatedModelSchemaFields(mode),
      create_new_branch: z
        .boolean()
        .optional()
        .describe('Create a new working branch (default true)'),
      branch_name: z.string().optional().describe('Optional new branch name'),
      auto_push: z.boolean().optional().describe('Auto-push commits (default true)'),
      plugins: z.array(z.string()).optional().describe('Plugin ids to enable'),
      is_shared: z
        .boolean()
        .optional()
        .describe('When true, every authenticated user on this instance can open the session'),
      notify_parent: z
        .boolean()
        .optional()
        .describe(
          'Registers a persistent WatchAgent on the new session’s primary builder. Wake when that turn ends or waits for approval. Global sessions only.'
        ),
    },
    handler: async ({
      repo_id,
      base_branch,
      branch,
      is_global = false,
      initial_prompt,
      preset_model_id,
      agent_config_id,
      model,
      model_params,
      create_new_branch = true,
      branch_name,
      auto_push = true,
      plugins,
      is_shared,
      notify_parent = false,
    }) => {
      const blocked = mcpReadOnlyBlocked(ctx);
      if (blocked) return blocked;
      if (!is_global && repo_id == null) {
        return fail('repo_id is required unless is_global is true');
      }
      const allowedRepoIds = getAllowedRepoIds ? await getAllowedRepoIds() : null;
      if (is_global && allowedRepoIds != null && ctx.mcpClient) {
        return fail(
          'This MCP client cannot create global sessions because repository access is restricted.'
        );
      }
      if (!is_global && !isRepoAllowed(allowedRepoIds, repo_id)) {
        if (isSlackGlobalSession) {
          return fail(
            `Repository ${repo_id} is outside what this Slack global session may work in.`
          );
        }
        if (ctx.mcpClient) {
          return fail(`Repository ${repo_id} is not allowed for this MCP client.`);
        }
        return fail(`Repository ${repo_id} is not allowed for this integration.`);
      }
      if (notify_parent && (callerSession?.id == null || callerAgent?.id == null)) {
        return fail(
          'notify_parent requires an in-session agent (caller session and agent); external MCP callers cannot receive wake-ups.'
        );
      }
      if (notify_parent && !isGlobalSession(callerSession)) {
        return fail(
          'Only global sessions can observe the sessions they create — a repo session cannot watch its children. ' +
            'Create the session without notify_parent, or run the orchestration from a global session.'
        );
      }
      let resolvedBaseBranch = base_branch;
      if (!is_global) {
        const branchResolution = resolveCreateSessionBaseBranch(base_branch, branch);
        if (branchResolution.error) {
          return fail(branchResolution.error);
        }
        resolvedBaseBranch = branchResolution.base_branch;
      }

      let fullUser;
      try {
        fullUser = await app.service('users').get(userId, {});
      } catch (err) {
        return fail(err.message);
      }

      let repoWithKeys = null;
      if (!is_global) {
        const access = await requireRepoAccess(repo_id);
        if (!access) {
          return fail(`Repository ${repo_id} not found or not linked to your account.`);
        }
        repoWithKeys = (await loadRepoWithKeys(repo_id)) ?? {
          id: access.id,
          full_name: access.full_name,
        };
      }

      const db = app.get('db');
      let resolved;
      try {
        resolved = await resolveBuilderModel(db, userId, {
          preset_model_id: preset_model_id ?? null,
          agent_config_id: agent_config_id ?? null,
          model: model ?? null,
          model_params: model_params ?? null,
          repo_id: is_global ? null : repo_id,
          app,
        });
      } catch (err) {
        return fail(err.message);
      }

      let config;
      try {
        config = await loadOwnedAgentConfig(db, resolved.agent_config_id, userId);
      } catch (err) {
        return fail(err.message);
      }

      const agent_sdk = config.sdk;
      if (!app.service('agent-configs').getSdkMeta(agent_sdk)) {
        return fail(`Agent SDK "${agent_sdk}" is not available for this configuration.`);
      }

      let modelParams = stringifyModelParamsForStorage(resolved.model_params);
      if (!modelParams && resolved.model) {
        await ensureBuiltInSdkPluginsRegistered();
        const plugin = getSdkPlugin(agent_sdk);
        try {
          const models = await loadModelsForSdk(fullUser, agent_sdk, null, app, {
            agentConfigId: resolved.agent_config_id,
          });
          const resolvedParams = plugin?.resolveModelParams?.({
            models,
            modelId: resolved.model,
            user: fullUser,
          });
          modelParams = stringifyModelParamsForStorage(resolvedParams);
        } catch {
          // Model list unavailable — session still starts with model id only (no variant params).
        }
      }

      const details = {
        is_global: Boolean(is_global),
        repo_id: is_global ? null : repo_id,
        repo_full_name: is_global ? null : repoWithKeys.full_name,
        base_branch: is_global ? null : resolvedBaseBranch,
        create_new_branch: is_global ? null : create_new_branch,
        branch_name: !is_global && branch_name ? branch_name : null,
        auto_push: is_global ? null : auto_push,
        initial_prompt,
        model: resolved.model,
        model_params: modelParams ?? null,
        agent_sdk,
        agent_config_id: resolved.agent_config_id,
        preset_model_id: preset_model_id ?? null,
        plugins: plugins?.length ? plugins : [],
        is_shared: Boolean(is_shared),
        notify_parent: Boolean(notify_parent),
        ...(is_global && (ctx.integrationId ?? callerSession?.integration_id) != null
          ? { integration_id: ctx.integrationId ?? callerSession.integration_id }
          : {}),
        ...(is_global && ctx.integrationContext
          ? { integration_context_json: ctx.integrationContext }
          : {}),
      };

      if (createSessionNeedsUserApproval(callerSession)) {
        return ok({
          message:
            'Waiting for the user to approve this new session. End your turn and do not retry CreateSession.',
          approval_requested: true,
          status: 'awaiting_create_session_approval',
          instruction: CREATE_SESSION_AWAITING_APPROVAL_INSTRUCTION,
          request_id: randomUUID(),
          ...details,
        });
      }
      try {
        const { session, warning } = await createApprovedSession(
          app,
          userParams,
          fullUser,
          details,
          {
            callerSession,
            callerAgentId: callerAgent?.id ?? null,
            initialMessageMeta: ctx.initialMessageMeta ?? null,
            initialLabel: ctx.initialLabel ?? null,
          }
        );
        const sessionPath = `/sessions/${session.id}`;
        const message = warning
          ? `Session created: ${sessionPath}. ${warning}`
          : `Session created: ${sessionPath}`;
        return ok({
          sessionId: session.id,
          sessionPath,
          message,
          ...details,
        });
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}
