import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isGlobalSession } from '../../../../shared/session-scope.js';
import { ok, fail, mcpReadOnlyBlocked } from '../lib/result.js';
import { requireOwnedSessionById, buildMcpUserMessageJson } from '../lib/session-resolution.js';
import { resolveMcpMessageSender } from '../lib/mcp-message-sender.js';
import { getAgentById, getAgentBySessionRef } from '../../agents-db.js';
import { sessionMessageIdentity } from '../../feathers/message-create-fields.js';

/**
 * Execute a validated CreateAgentMessage / CreateSessionMessage payload (shared by immediate execution and post-approval execution).
 */
export async function executeCreateAgentMessageAction(app, userId, pendingAction) {
  const {
    session_id,
    send_at,
    force,
    identity,
    message_json,
    agent_id,
    target_meta,
    notify_parent_agent_id,
    parent_turn_id,
  } = pendingAction;
  const meta = target_meta ?? {
    session_id,
    ...(agent_id != null ? { agent_id } : {}),
  };
  const parentFields = {
    ...(notify_parent_agent_id != null ? { notify_parent_agent_id } : {}),
    ...(parent_turn_id != null ? { parent_turn_id } : {}),
  };
  const allowParent =
    notify_parent_agent_id != null || parent_turn_id != null
      ? { _allowNotifyParentAgent: true }
      : {};

  if (send_at) {
    const row = await app
      .service('queued-messages')
      .schedule(
        { session_id, message_json, send_at, ...identity, ...parentFields },
        { user: { id: userId } }
      );
    return {
      scheduled: true,
      queued_message_id: row.id,
      send_at: row.send_at,
      ...parentFields,
      ...meta,
    };
  }

  const userParams = { provider: 'rest', user: { id: userId }, ...allowParent };
  const result = await app.service('messages').create(
    {
      session_id,
      type: 'user',
      subtype: 'mcp',
      message_json,
      ...identity,
      ...parentFields,
      ...(force ? { force: true } : {}),
    },
    userParams
  );
  if (result?.queued) {
    return {
      queued: true,
      queued_message_id: result.queued_message_id,
      ...parentFields,
      ...meta,
    };
  }
  return { message_id: result.id, ...parentFields, ...meta };
}

export const executeCreateSessionMessageAction = executeCreateAgentMessageAction;

async function resolveMessageAgent(db, sessionId, { agent_id, agent_ref }) {
  if (agent_id != null && agent_ref != null) {
    const byId = await getAgentById(db, agent_id);
    if (!byId || byId.session_id !== sessionId) return { error: 'Agent not found' };
    if (Number(byId.ref) !== Number(agent_ref)) {
      return { error: 'agent_id and agent_ref refer to different agents' };
    }
    return { agent: byId };
  }
  if (agent_id != null) {
    const agent = await getAgentById(db, agent_id);
    if (!agent || agent.session_id !== sessionId) return { error: 'Agent not found' };
    return { agent };
  }
  if (agent_ref != null) {
    const agent = await getAgentBySessionRef(db, sessionId, agent_ref);
    if (!agent) return { error: 'Agent not found' };
    return { agent };
  }
  const agent = await db('agents').where({ session_id: sessionId, is_primary: 1 }).first();
  if (!agent) return { error: 'Agent not found' };
  return { agent };
}

export function createCreateAgentMessageTool(ctx, { toolName = 'CreateAgentMessage' } = {}) {
  const { app, userId, callerSession } = ctx;
  return {
    name: toolName,
    description:
      'IMPORTANT: Do not use this tool unless the user explicitly asks you to send or schedule a message to an agent. ' +
      'Send a user message now, or schedule it with send_at (ISO timestamp in the future). ' +
      'You may post to any of your sessions (session_id must belong to your account). ' +
      'Omit agent_id and agent_ref to message that session’s primary builder. ' +
      'Immediate sends while the agent is running are queued for the next turn, like the UI Send button — the result includes queued_message_id. ' +
      'A sent message returns message_id. Set notify_parent true for global sessions or in-session subagents when you want the child’s last assistant message when this message’s turn ends; when a per-repo session messages another session, it generally does not need notify_parent or WatchAgent. ' +
      'Set force to deliver into the active turn now (steering), same as force-send in chat. ' +
      'Uses that agent’s stored configuration and model (no preset_model_id or other model overrides).',
    schema: {
      session_id: z.number().int().describe('Target session id'),
      text: z.string().trim().min(1).describe('User message text (non-empty)'),
      agent_id: z
        .number()
        .int()
        .optional()
        .describe('Agent database id. Omit with agent_ref to message the primary builder'),
      agent_ref: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Session-relative agent ref from ListAgents. Omit with agent_id for the primary builder'
        ),
      send_at: z
        .string()
        .optional()
        .describe('ISO timestamp — deliver at this time instead of sending immediately'),
      force: z
        .boolean()
        .optional()
        .describe(
          'When sending immediately while the agent is already running: steer into the active turn instead of queueing for the next turn'
        ),
      notify_parent: z
        .boolean()
        .optional()
        .describe(
          'When true, you receive the child’s last assistant message when this message’s turn ends (sent, queued while busy, or send_at scheduled). Prefer this over WatchAgent for follow-ups you send; per-repo sessions messaging another session generally do not need notify_parent or WatchAgent.'
        ),
    },
    handler: async (args) => {
      const blocked = mcpReadOnlyBlocked(ctx);
      if (blocked) return blocked;
      const { session_id, text, send_at, force, agent_id, agent_ref, notify_parent } = args;
      const body = String(text ?? '').trim();
      if (!body) return fail('text is required');
      const owned = await requireOwnedSessionById(
        app,
        session_id,
        userId,
        callerSession,
        ctx.getAllowedRepoIds
      );
      if (owned.error) return fail(owned.error);

      const db = app.get('db');
      const resolved = await resolveMessageAgent(db, session_id, { agent_id, agent_ref });
      if (resolved.error) return fail(resolved.error);
      const agent = resolved.agent;
      if (agent.agent_type !== 'builder' && agent.agent_type !== 'subagent') {
        return fail('Only builder and subagent agents accept messages');
      }

      let identity;
      try {
        identity = sessionMessageIdentity(agent);
      } catch (err) {
        return fail(err.message);
      }

      const mcpSender = await resolveMcpMessageSender(db, ctx);
      const message_json = buildMcpUserMessageJson(body, mcpSender);
      const targetMeta = {
        session_id,
        session_label: (owned.session.label ?? '').trim() || `Session ${session_id}`,
        is_global: !!owned.session.is_global,
        repo_id: owned.session.repo_id ?? null,
        agent_id: agent.id,
        ...(agent.ref != null ? { agent_ref: agent.ref } : {}),
        ...(agent.name ? { agent_name: agent.name } : {}),
      };

      const isCrossSessionFromNonGlobal =
        callerSession != null &&
        !isGlobalSession(callerSession) &&
        Number(session_id) !== Number(callerSession.id);

      if (notify_parent === true && ctx.callerAgent?.id == null) {
        return fail('notify_parent requires an in-session caller agent');
      }

      let parentTurnId = null;
      if (
        agent.agent_type === 'subagent' &&
        ctx.callerAgent?.id != null &&
        Number(agent.parent_agent_id) === Number(ctx.callerAgent.id)
      ) {
        const callerRow = await getAgentById(db, ctx.callerAgent.id);
        parentTurnId = callerRow?.active_turn_id ?? ctx.callerAgent.active_turn_id ?? null;
      }

      const pendingAction = {
        tool: toolName,
        session_id,
        text: body,
        send_at: send_at ?? null,
        force: Boolean(force),
        agent_id: agent.id,
        agent_ref: agent.ref ?? null,
        identity,
        message_json,
        target_meta: targetMeta,
        ...(notify_parent === true && ctx.callerAgent?.id != null
          ? { notify_parent_agent_id: ctx.callerAgent.id }
          : {}),
        ...(parentTurnId != null ? { parent_turn_id: parentTurnId } : {}),
      };

      if (isCrossSessionFromNonGlobal) {
        const requestId = randomUUID();
        return ok({
          approval_requested: true,
          status: 'awaiting_session_action_approval',
          tool: toolName,
          request_id: requestId,
          summary: send_at
            ? `Schedule message to session #${session_id}`
            : `Send message to session #${session_id}`,
          target_session_id: session_id,
          target_session_label: owned.session?.label ?? null,
          pending_action: pendingAction,
          message:
            'User approval is required before a repo session can send a message to another session. Accept/Deny buttons are shown on this tool call in chat. End your turn and wait for the user to respond.',
          instruction: `Do not retry ${toolName} while approval is pending. End your turn immediately; Baguette will post the approval outcome as a new user message when the user clicks Accept or Deny.`,
        });
      }

      try {
        const result = await executeCreateAgentMessageAction(app, userId, pendingAction);
        return ok(result);
      } catch (err) {
        return fail(err.message);
      }
    },
  };
}

export function createCreateSessionMessageTool(ctx) {
  return createCreateAgentMessageTool(ctx, { toolName: 'CreateSessionMessage' });
}
