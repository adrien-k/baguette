import { builderChatActiveKey } from './agents-db.js';
import { reviewTurnKey } from './review-agent-turn.js';
import { servicePathForSdk } from '../agent-sdks/registry.js';
import { ensureBuiltInSdkPluginsRegistered } from '../agent-sdks/ensure-builtins-registered.js';

/**
 * In-memory SDK turn for this agent, if one is still registered.
 * @param {import('feathers').Application} app
 * @param {object | null | undefined} agent
 */
export async function resolveActiveAgentSessionState(app, agent) {
  if (!agent?.agent_sdk) return null;
  let path = servicePathForSdk(agent.agent_sdk);
  if (!path) {
    await ensureBuiltInSdkPluginsRegistered();
    path = servicePathForSdk(agent.agent_sdk);
  }
  if (!path) return null;
  let agentService = null;
  try {
    agentService = app.service(path);
  } catch {
    return null;
  }
  if (!agentService?.getActiveSession) return null;
  const key =
    agent.agent_type === 'reviewer' ? reviewTurnKey(agent.id) : builderChatActiveKey(agent);
  return agentService.getActiveSession(key) ?? null;
}

/**
 * True while the SDK turn has not finished yet.
 * Covers the gap after `active_turn_id` is cleared and before the in-memory session is dropped.
 * @param {import('feathers').Application} app
 * @param {object | null | undefined} agent
 */
export async function agentSdkTurnStillOpen(app, agent) {
  if (!agent) return false;
  if (agent.active_turn_id != null) return true;
  const state = await resolveActiveAgentSessionState(app, agent);
  return state != null;
}
