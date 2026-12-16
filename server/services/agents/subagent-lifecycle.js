import { BadRequest, NotFound } from 'feathers/errors';
import { isGlobalSession } from '../../../shared/session-scope.js';
import { stringifyModelParamsForStorage } from '../../../shared/agent-session-defaults.js';
import logger from '../../logger.js';
import { agentFailureError, hydrateAgentFailureErrors } from '../agent-error-message.js';
import { resolveMcpStartSubagentModel } from '../agent-mcp-model-resolver.js';
import {
  getAgentById,
  insertAgentObserver,
  isParentAncestorOf,
  notifyParentAgentIds,
  SESSION_AGENT_TYPES,
} from '../agents-db.js';
import { resolveMcpMessageSenderForParentAgent } from '../mcp/lib/mcp-message-sender.js';
import {
  buildMcpUserMessageJson,
  summarizeAssistantMessage,
} from '../mcp/lib/session-resolution.js';
import {
  assertIsolatedWorktreeAllowed,
  killTasksUnderSubagentWorktrees,
  provisionIsolatedSubagentWorktree,
  subagentWorktreePayload,
  teardownIsolatedSubagentWorktree,
} from '../subagent-worktree.js';
import { waitForAgentTurnEnd } from '../wait-for-agent-turn.js';

async function resolveStartSubagentParentId(db, sessionId, parentAgentId) {
  if (parentAgentId == null || parentAgentId === '') return null;
  const id = Number(parentAgentId);
  if (!Number.isFinite(id)) throw new BadRequest('Invalid parent_agent_id');
  const parent = await getAgentById(db, id);
  if (!parent || parent.session_id !== sessionId) {
    throw new BadRequest('parent_agent_id not found in session');
  }
  if (parent.agent_type === 'reviewer') {
    throw new BadRequest('Cannot attach subagent to reviewer parent');
  }
  return id;
}

async function awaitAgentTurnResult(app, sessionId, agentId) {
  const db = app.get('db');
  const agent = await getAgentById(db, agentId);
  await hydrateAgentFailureErrors(db, [agent]);
  const lastAssistant = await db('session_messages')
    .where({ session_id: sessionId, agent_id: agentId, type: 'assistant' })
    .orderBy('id', 'desc')
    .first();
  return {
    agent_id: agent.id,
    ref: agent.ref,
    agent_type: agent.agent_type,
    status: agent.status,
    error_message: agentFailureError(agent),
    session_id: sessionId,
    last_assistant_message: summarizeAssistantMessage(lastAssistant),
    ...(agent.agent_type === 'subagent' ? subagentWorktreePayload(agent) : {}),
  };
}

/** Subagent create rules: repo session, name, parent, and parent turn. */
export async function prepareSubagentCreateData(db, data) {
  const session = await db('sessions').where({ id: data.session_id }).first();
  if (!session) throw new NotFound('Session not found');
  if (isGlobalSession(session)) {
    throw new BadRequest(
      'Global sessions cannot create subagents. Start a repo session with CreateSession instead.'
    );
  }
  const name = data.name?.trim();
  if (!name) throw new BadRequest('name is required for a subagent');
  data.is_primary = 0;
  // Parent wake-ups are `agent_observers` rows created by StartSubagent (notify_parent).
  delete data.notify_parent;
  if (data.parent_agent_id != null) {
    data.parent_agent_id = await resolveStartSubagentParentId(
      db,
      data.session_id,
      data.parent_agent_id
    );
  }
  if (data.parent_turn_id != null) {
    const turnId = Number(data.parent_turn_id);
    if (Number.isInteger(turnId) && turnId > 0) {
      data.parent_turn_id = turnId;
    } else {
      delete data.parent_turn_id;
    }
  }
}

/** Tear down an isolated subagent worktree before the agent row is deleted. */
export async function teardownIsolatedWorktreeOnRemove(app, row) {
  if (!row.worktree_path) return;
  const db = app.get('db');
  const session = await db('sessions').where({ id: row.session_id }).first();
  const repo =
    session?.repo_id != null ? await db('repos').where({ id: session.repo_id }).first() : null;
  await killTasksUnderSubagentWorktrees(app, row.session_id, [row]);
  await teardownIsolatedSubagentWorktree(repo, {
    worktree_path: row.worktree_path,
    local_branch: row.local_branch,
  });
}

async function rollbackSubagentStart(service, repo, agent, params, worktreeMeta) {
  if (worktreeMeta) {
    await teardownIsolatedSubagentWorktree(repo, {
      worktree_path: worktreeMeta.worktree_path_stored,
      local_branch: worktreeMeta.local_branch,
    });
  }
  await service.remove(agent.id, { user: params.user, provider: undefined });
}

export async function startSubagent(service, data, params) {
  const sessionId = Number(data?.session_id);
  const name = data?.name != null ? String(data.name).trim() : '';
  const initialPrompt = data?.initial_prompt != null ? String(data.initial_prompt).trim() : '';
  if (!Number.isFinite(sessionId)) throw new BadRequest('session_id is required');
  if (!name) throw new BadRequest('name is required');
  if (!initialPrompt) throw new BadRequest('initial_prompt is required');

  const waitForCompletion = data.wait_for_completion !== false;
  const notifyParent = data.notify_parent === true;
  const isolatedWorktree = data.isolated_worktree === true;

  const session = await service.app.service('sessions').get(sessionId, { user: params.user });
  if (isGlobalSession(session)) {
    throw new BadRequest(
      'Global sessions cannot create subagents. Start a repo session with CreateSession instead.'
    );
  }
  if (isolatedWorktree) {
    assertIsolatedWorktreeAllowed(session);
  }
  const db = service.app.get('db');
  const repo =
    session.repo_id != null ? await db('repos').where({ id: session.repo_id }).first() : null;
  const parentAgentId = await resolveStartSubagentParentId(
    db,
    sessionId,
    data.parent_agent_id ?? null
  );
  const parentAgent = parentAgentId != null ? await getAgentById(db, parentAgentId) : null;
  const parentTurnId = parentAgent?.active_turn_id ?? null;
  const resolved = await resolveMcpStartSubagentModel(db, params.user.id, {
    session_id: sessionId,
    preset_model_id: data.preset_model_id ?? null,
    agent_config_id: data.agent_config_id ?? null,
    model: data.model ?? null,
    model_params: data.model_params ?? null,
    repo_id: session.repo_id ?? null,
    app: service.app,
  });

  const modelParamsStored = stringifyModelParamsForStorage(resolved.model_params);

  const agent = await service.create(
    {
      session_id: sessionId,
      agent_type: 'subagent',
      name,
      agent_config_id: resolved.agent_config_id,
      model: resolved.model,
      model_params: modelParamsStored,
      initial_prompt: initialPrompt,
      ...(parentAgentId != null ? { parent_agent_id: parentAgentId } : {}),
      ...(parentTurnId != null ? { parent_turn_id: parentTurnId } : {}),
    },
    { ...params, provider: 'rest' }
  );

  let worktreeMeta = null;
  if (isolatedWorktree) {
    try {
      worktreeMeta = await provisionIsolatedSubagentWorktree(session, repo, agent.id);
      await service.patch(
        agent.id,
        {
          worktree_path: worktreeMeta.worktree_path_stored,
          local_branch: worktreeMeta.local_branch,
        },
        { user: params.user, provider: undefined }
      );
    } catch (err) {
      await rollbackSubagentStart(service, repo, agent, params, worktreeMeta);
      throw err;
    }
  }

  // Observer row must exist before the first message dispatches the turn — a very
  // fast turn would otherwise go terminal before the wake-up subscription lands.
  if (notifyParent && parentAgentId != null) {
    try {
      await insertAgentObserver(service.app.get('db'), {
        agentId: agent.id,
        observerAgentId: parentAgentId,
      });
    } catch (err) {
      logger.warn(
        { agentId: agent.id, parentAgentId, err: err?.message },
        'Failed to insert subagent notify_parent observer row'
      );
    }
  }

  const mcpSender = await resolveMcpMessageSenderForParentAgent(db, sessionId, parentAgentId);
  const message_json = buildMcpUserMessageJson(initialPrompt, mcpSender);

  try {
    await service.app.service('messages').create(
      {
        session_id: sessionId,
        type: 'user',
        subtype: 'mcp',
        message_json,
        agent_id: agent.id,
        agent_sdk: resolved.agent_sdk,
        model: resolved.model,
        ...(modelParamsStored != null ? { model_params: modelParamsStored } : {}),
        agent_config_id: resolved.agent_config_id,
        ...(parentTurnId != null ? { parent_turn_id: parentTurnId } : {}),
      },
      {
        user: params.user,
        provider: 'rest',
        ...(parentTurnId != null ? { _allowNotifyParentAgent: true } : {}),
      }
    );
  } catch (err) {
    await rollbackSubagentStart(service, repo, agent, params, worktreeMeta);
    throw err;
  }

  if (!waitForCompletion) {
    const fresh = await getAgentById(service.app.get('db'), agent.id);
    const watching = await notifyParentAgentIds(service.app.get('db'), [agent.id]);
    return {
      agent_id: agent.id,
      ref: agent.ref,
      status: fresh?.status ?? agent.status,
      session_id: sessionId,
      notify_parent: watching.has(agent.id),
      ...subagentWorktreePayload(fresh ?? agent),
    };
  }

  await waitForAgentTurnEnd(service.app.get('db'), agent.id);
  return awaitAgentTurnResult(service.app, sessionId, agent.id);
}

async function resolveAwaitAgentTarget(db, sessionId, data) {
  const agentId = data?.agent_id != null ? Number(data.agent_id) : null;
  const agentRef = data?.agent_ref != null ? Number(data.agent_ref) : null;
  if (!Number.isFinite(agentId) && !Number.isFinite(agentRef)) {
    throw new BadRequest('agent_id or agent_ref is required');
  }
  let agent = null;
  if (Number.isFinite(agentId)) {
    agent = await getAgentById(db, agentId);
  } else {
    agent = await db('agents').where({ session_id: sessionId, ref: agentRef }).first();
  }
  if (!agent || agent.session_id !== sessionId) {
    throw new NotFound('Agent not found');
  }
  if (!SESSION_AGENT_TYPES.includes(agent.agent_type)) {
    throw new NotFound('Agent not found');
  }
  return agent;
}

export async function awaitAgent(service, data, params) {
  const sessionId = Number(data?.session_id);
  if (!Number.isFinite(sessionId)) throw new BadRequest('session_id is required');
  await service.app.service('sessions').get(sessionId, { user: params.user });
  const db = service.app.get('db');
  const agent = await resolveAwaitAgentTarget(db, sessionId, data);
  const callerAgentId = data?.caller_agent_id != null ? Number(data.caller_agent_id) : null;
  if (Number.isFinite(callerAgentId)) {
    if (callerAgentId === agent.id) {
      throw new BadRequest(
        'Cannot await your own agent while its turn is running — end the wait or use a different tool.'
      );
    }
    if (await isParentAncestorOf(db, agent.id, callerAgentId)) {
      throw new BadRequest(
        'Cannot await a parent agent while your turn is running — that deadlocks with attach.'
      );
    }
  }
  if (agent.status === 'running') {
    await waitForAgentTurnEnd(db, agent.id);
  }
  return awaitAgentTurnResult(service.app, sessionId, agent.id);
}
