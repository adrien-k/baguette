import { baguetteToolPausesForUserAfterSuccess } from '../../../../shared/baguette-mcp-tool-names.js';
import { baguetteMcpToolSucceeded } from '../../baguette-mcp-tool-result.js';
import { spillOversizedToolResult, TOOL_RESULTS_DIR } from './spill-oversized-results.js';
import path from 'node:path';
import { resolveDataDirRelativePath } from '../../../config.js';
import { markAwaitingUserAfterTurnEndingTool } from '../../agent-awaiting-user.js';
import { builderChatActiveKey, listAgentsForSession } from '../../agents-db.js';
import { reviewTurnKey } from '../../review-agent-turn.js';
import { servicePathForSdk } from '../../../agent-sdks/registry.js';
import { ensureBuiltInSdkPluginsRegistered } from '../../../agent-sdks/ensure-builtins-registered.js';

async function agentServiceForSdk(app, sdk) {
  await ensureBuiltInSdkPluginsRegistered();
  const path = servicePathForSdk(sdk);
  try {
    return app.service(path);
  } catch {
    return null;
  }
}

function activeKeyForAgent(agent) {
  if (agent.agent_type === 'reviewer') return reviewTurnKey(agent.id);
  if (agent.agent_type === 'builder' || agent.agent_type === 'subagent') {
    return builderChatActiveKey(agent);
  }
  return null;
}

async function resolveStateForAgent(app, agent) {
  if (!agent?.agent_sdk) return null;
  const key = activeKeyForAgent(agent);
  if (key == null) return null;
  const agentService = await agentServiceForSdk(app, agent.agent_sdk);
  if (!agentService?.getActiveSession) return null;
  const state = agentService.getActiveSession(key);
  if (!state) return null;
  if (!state.agentId) state.agentId = agent.id;
  return state;
}

/** When the caller agent is unknown, pick the only in-memory turn for this session. */
async function resolveSoleActiveSessionState(app, sessionId) {
  const db = app.get('db');
  const agents = await listAgentsForSession(db, sessionId);
  const matches = [];
  for (const agent of agents) {
    const state = await resolveStateForAgent(app, agent);
    if (state) matches.push(state);
  }
  if (matches.length === 1) return matches[0];
  return null;
}

async function resolveActiveSessionState(app, sessionId, callerAgent = null) {
  if (callerAgent) return resolveStateForAgent(app, callerAgent);
  return resolveSoleActiveSessionState(app, sessionId);
}

async function markAwaitingUserAfterTurnEndingBaguetteTool(app, session, callerAgent = null) {
  const sessionId = session.id;
  const userId = session.user_id;
  const sessionState = await resolveActiveSessionState(app, sessionId, callerAgent);
  await markAwaitingUserAfterTurnEndingTool(app, sessionId, userId, sessionState);
}

function combineAbortSignals(a, b) {
  if (a && b) return AbortSignal.any([a, b]);
  return a || b || undefined;
}

function wrapBaguetteToolHandler(session, app, name, handler, callerAgent = null) {
  return async (args, extra) => {
    let toolExtra = extra;
    if (name === 'WatchAgent') {
      const sessionState = await resolveActiveSessionState(app, session.id, callerAgent);
      const signal = combineAbortSignals(
        sessionState?.abortController?.signal ?? null,
        extra?.signal ?? null
      );
      if (signal) {
        toolExtra = { ...(extra && typeof extra === 'object' ? extra : {}), signal };
      }
    }
    const result = await handler(args, toolExtra);
    const sessionPath = resolveDataDirRelativePath(session.session_path) || session.session_path;
    const guarded = sessionPath
      ? await spillOversizedToolResult(result, {
          baseDir: path.join(sessionPath, TOOL_RESULTS_DIR),
          cwd: sessionPath,
          toolName: name,
        })
      : result;
    if (
      baguetteToolPausesForUserAfterSuccess(name, args, guarded) &&
      baguetteMcpToolSucceeded(guarded)
    ) {
      await markAwaitingUserAfterTurnEndingBaguetteTool(app, session, callerAgent);
    }
    return guarded;
  };
}

export function wrapBaguetteToolList(session, app, toolList, { agent = null } = {}) {
  return toolList.map(({ name, description, schema, handler }) => ({
    name,
    description,
    schema,
    handler: wrapBaguetteToolHandler(session, app, name, handler, agent),
  }));
}
