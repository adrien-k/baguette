/**
 * Model for one agent turn: explicit fields on the message/queue/loop row, else the
 * session default. Creating a message with an explicit model must not patch the session.
 *
 * Explicit `model` on a row selects that model for the turn (`model_params` may be null).
 * SDKs with `requiresModelParamsOnTurn` usually set both. Omit both to use the session default.
 */

/** Baguette-injected user message (collapsed Baguette block in chat). */
export function isBaguetteUserMessage(parsed) {
  return parsed?.type === 'user' && (parsed.source === 'baguette' || parsed.subtype === 'baguette');
}

/** User message from a session loop run (same collapsed UI as Baguette). */
export function isLoopUserMessage(parsed) {
  return parsed?.type === 'user' && (parsed.source === 'loop' || parsed.subtype === 'loop');
}

/** User message injected via Baguette MCP (CreateAgentMessage, etc.). */
export function isMcpUserMessage(parsed) {
  return parsed?.type === 'user' && (parsed.source === 'mcp' || parsed.subtype === 'mcp');
}

/**
 * MCP sends and Baguette wake-ups (including a same-session subagent finishing)
 * wait in the turn queue while the agent is awaiting approval. A message typed
 * in this chat is delivered immediately.
 * @param {object|null|undefined} parsed
 */
export function queuesWhileAwaitingApproval(parsed) {
  return isMcpUserMessage(parsed) || isBaguetteUserMessage(parsed);
}

/** Server-initiated message reporting the outcome of a GitPush approval modal. */
export function isGitPushOutcomeMessage(parsed) {
  return parsed?.type === 'user' && parsed.subtype === 'git_push_outcome';
}

/** Server-initiated message reporting the outcome of a CreateSession approval card. */
export function isCreateSessionOutcomeMessage(parsed) {
  return parsed?.type === 'user' && parsed.subtype === 'create_session_outcome';
}

/** Server-initiated message reporting the outcome of a RequestMcpServer approval card. */
export function isRequestMcpServerOutcomeMessage(parsed) {
  return parsed?.type === 'user' && parsed.subtype === 'request_mcp_server_outcome';
}

/**
 * Reply that continues a turn paused for user approval (questions, plan confirmation, GitPush, CreateSession, RequestMcpServer).
 * These may arrive while that turn is still finishing, or after it has ended.
 */
const APPROVAL_RESPONSE_SUBTYPES = new Set([
  'ask_user_answer',
  'plan_proceed',
  'git_push_outcome',
  'create_session_outcome',
  'request_mcp_server_outcome',
]);

export function isApprovalResponseMessage(parsed) {
  return parsed?.type === 'user' && APPROVAL_RESPONSE_SUBTYPES.has(parsed.subtype);
}

export function isApprovalResponseMessageJson(messageJson) {
  try {
    return isApprovalResponseMessage(JSON.parse(messageJson || '{}'));
  } catch {
    return false;
  }
}

/** User or MCP message that can be steered into the active turn (`force` on messages.create). */
export function isSteerableUserMessage(parsed) {
  return isHumanUserMessage(parsed) || isMcpUserMessage(parsed);
}

/**
 * User message delivered into the running turn (`force` on the message row).
 * Shown in chat outside the Worked group; tool calls before and after stay in one run.
 */
export function isSteeringUserMessage(msg) {
  return msg?.type === 'user' && msg.force === true && isTurnStartingUserMessage(msg);
}

/** User-typed chat message (not Baguette-injected, not a tool-result carrier). */
export function isHumanUserMessage(parsed) {
  if (parsed?.type !== 'user') return false;
  if (parsed.legacy_tool_result_carrier) return false;
  if (isBaguetteUserMessage(parsed)) return false;
  if (isLoopUserMessage(parsed)) return false;
  if (isMcpUserMessage(parsed)) return false;
  if (isGitPushOutcomeMessage(parsed)) return false;
  if (isCreateSessionOutcomeMessage(parsed)) return false;
  if (isRequestMcpServerOutcomeMessage(parsed)) return false;
  if (typeof parsed.content === 'string') return true;
  if (Array.isArray(parsed.content)) {
    return !parsed.content.some((b) => b.type === 'tool_result');
  }
  const content = parsed.message?.content;
  if (typeof content === 'string') return true;
  if (Array.isArray(content)) return !content.some((b) => b.type === 'tool_result');
  return false;
}

/** User, Baguette-injected, or MCP message that starts a new agent turn. */
export function isTurnStartingUserMessage(msg) {
  if (msg?.type !== 'user') return false;
  return (
    isHumanUserMessage(msg) ||
    isBaguetteUserMessage(msg) ||
    isLoopUserMessage(msg) ||
    isMcpUserMessage(msg) ||
    isApprovalResponseMessage(msg)
  );
}

/**
 * Index of the user message that started the latest agent turn, or 0 when none.
 * @param {object[]} messages reconciled session messages in order
 */
export function findLastTurnStartIndex(messages) {
  if (!Array.isArray(messages)) return 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isTurnStartingUserMessage(messages[i])) return i;
  }
  return 0;
}

/** @param {Record<string, unknown>|null|undefined} source */
function readTurnModelPair(source) {
  const hasModel = source?.model != null && String(source.model).trim() !== '';
  const hasParams = source?.model_params != null;
  return {
    hasModel,
    hasParams,
    model: hasModel ? String(source.model).trim() : null,
    modelParams: hasParams ? source.model_params : null,
  };
}

/**
 * Model + params for one turn: explicit snapshot on the row, or the session default.
 */
export function resolveTurnModel(source, session) {
  const pair = readTurnModelPair(source);
  if (pair.hasModel) {
    return { model: pair.model, modelParams: pair.modelParams };
  }
  const sessionPair = readTurnModelPair(session);
  return {
    model: sessionPair.model ?? session?.model ?? null,
    modelParams: sessionPair.modelParams ?? session?.model_params ?? null,
  };
}

/**
 * Strict model snapshot for one turn, taken from the message row only — no session
 * fallback. Turns never inherit the session default at run time: rows snapshot their
 * model when created. SDKs with `requiresModelParamsOnTurn` also require `model_params`.
 *
 * @param {Record<string, unknown>} row - message / queued row carrying model + model_params
 * @param {{ sdk?: string|null, requiresModelParamsOnTurn?: boolean }} [opts]
 */
export function requireTurnModelFromRow(row, { sdk, requiresModelParamsOnTurn } = {}) {
  const pair = readTurnModelPair(row);
  if (!pair.hasModel) {
    throw new Error(`Message is missing model for this turn${sdk ? ` (${sdk})` : ''}`);
  }
  if (requiresModelParamsOnTurn && !pair.hasParams) {
    throw new Error(`Message is missing model_params for this turn${sdk ? ` (${sdk})` : ''}`);
  }
  return { model: pair.model, modelParams: pair.modelParams };
}

/** Fields to copy onto messages.create / queued-messages.create when model is explicit. */
export function turnModelCreateFields(source) {
  const { hasModel, model, modelParams } = readTurnModelPair(source);
  if (hasModel) {
    return { model, model_params: modelParams };
  }
  return {};
}

/**
 * When a human user message is created without an explicit model snapshot, persist the
 * session default on the row so chat history can show which model ran the turn.
 */
export function attachSessionTurnModelFields(data, session) {
  if (!data || data.type !== 'user') return data;
  const pair = readTurnModelPair(data);
  if (pair.hasModel) return data;
  let parsed;
  try {
    parsed = JSON.parse(data.message_json || '{}');
  } catch {
    return data;
  }
  if (!isHumanUserMessage(parsed) && !isBaguetteUserMessage(parsed) && !isLoopUserMessage(parsed)) {
    return data;
  }
  const sessionPair = readTurnModelPair(session);
  if (sessionPair.model) data.model = sessionPair.model;
  if (sessionPair.modelParams != null) data.model_params = sessionPair.modelParams;
  return data;
}
