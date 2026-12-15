import { isTurnStartingUserMessage, resolveTurnModel } from '../../shared/turn-model.js';
import { normalizeUserPayloadForStorage } from '../../shared/normalize-user-payload.js';
import { getAgentById } from './agents-db.js';
import { getAgentServiceForAgent } from './agent-session-routing.js';
import { persistTypedMessage } from './message-writer-factory.ts';
import { patchAgentInternal } from './feathers/agents.service.js';

/**
 * @param {object} row - DB message row
 */
export function parseUserRow(row) {
  try {
    return normalizeUserPayloadForStorage(JSON.parse(row.message_json || '{}'));
  } catch {
    return null;
  }
}

/**
 * Route a persisted user row to the SDK service for this session's agent config.
 * @param {import('feathers').Application} app
 * @param {object} row
 */
export async function dispatchCreatedMessageToAgents(app, row) {
  if (row.type !== 'user') return;
  const session = await app.get('db')('sessions').where({ id: row.session_id }).first();
  if (!session) return;
  const db = app.get('db');
  if (row.agent_id == null) return;
  const agentRow = await getAgentById(db, row.agent_id);
  if (!agentRow || agentRow.session_id !== row.session_id) return;
  const agent = await getAgentServiceForAgent(app, agentRow);
  if (typeof agent?.handleMessageCreated === 'function') {
    await agent.handleMessageCreated(row);
  }
}

/**
 * Persist a visible system status row when a user message targets a different agent SDK
 * than the one that owns this agent, and revert the optimistic `running` status that
 * `sessions.onMessageCreated` set when the row was created. Without this the message is
 * dropped silently and the agent stays `running` forever, blocking tied-session loops.
 *
 * @param {import('./feathers/agent-service-types.ts').AgentApp} app
 */
export async function reportSdkMismatchDrop(
  app,
  { session, row, channel, userId, sdk, expectedSdk }
) {
  const text =
    `Message for turn ${row.turn_id} targets agent SDK "${sdk}", but this agent runs ` +
    `"${expectedSdk}" — it was not processed. Fix the sender's model/agent-config to ` +
    `match this agent.`;
  const { model, modelParams } = resolveTurnModel(row, session);
  try {
    await persistTypedMessage(
      app,
      {
        sessionId: session.id,
        userId,
        agentId: row.agent_id,
        turnId: row.turn_id,
        channel,
        agentSdk: row.agent_sdk ?? undefined,
        model: model ?? session.model,
        modelParams,
        agentConfigId: row.agent_config_id ?? null,
      },
      {
        type: 'system',
        subtype: 'status',
        status: text,
      }
    );
  } catch {
    // Losing the status row must not prevent the status revert below.
  }
  const db = app.get('db');
  const agentRow = row.agent_id != null ? await getAgentById(db, row.agent_id) : null;
  if (agentRow?.status === 'running') {
    await patchAgentInternal(app, agentRow.id, { status: 'stopped' }, userId);
  }
}

/**
 * Shared turn-id validation and reject system message.
 *
 * @param {import('./feathers/agent-service-types.ts').AgentApp} app
 */
export async function rejectTurnMismatch(app, { session, row, channel, activeTurnId, userId }) {
  const text =
    `Cannot accept message for turn ${row.turn_id}: agent is still processing turn ${activeTurnId}. ` +
    'Wait for the current turn to finish or stop the session.';
  const { model, modelParams } = resolveTurnModel(row, session);
  await persistTypedMessage(
    app,
    {
      sessionId: session.id,
      userId,
      agentId: row.agent_id,
      turnId: row.turn_id,
      channel,
      agentSdk: row.agent_sdk ?? undefined,
      model: model ?? session.model,
      modelParams,
      agentConfigId: row.agent_config_id ?? null,
    },
    {
      type: 'system',
      subtype: 'status',
      status: text,
    }
  );
}

/**
 * @param {object} parsed
 */
export function isDispatchableUserMessage(parsed) {
  return isTurnStartingUserMessage(parsed);
}
