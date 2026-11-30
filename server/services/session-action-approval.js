import { BadRequest, NotFound } from 'feathers/errors';
import logger from '../logger.js';
import { baguetteMcpShortName } from '../../shared/baguette-mcp-tool-names.js';
import { parseMcpJsonResult } from '../../shared/parse-mcp-json-result.js';
import { normalizeUserPayloadForStorage } from '../../shared/normalize-user-payload.js';
import { getAgentById, getPrimaryBuilderAgent } from './agents-db.js';
import { sessionMessageIdentity } from './feathers/message-create-fields.js';
import { executeCreateSessionMessageAction } from './mcp/tools/create-agent-message.js';

const SESSION_ACTION_TOOLS = new Set(['CreateSessionMessage', 'CreateAgentMessage']);
const VALID_DECISIONS = new Set(['accept', 'deny']);

function toolNameFromPayload(payload) {
  const short = baguetteMcpShortName(payload?.name);
  if (SESSION_ACTION_TOOLS.has(short)) return short;
  const argTool = payload?.args?.tool;
  if (SESSION_ACTION_TOOLS.has(argTool)) return argTool;
  return null;
}

function isSessionActionToolPayload(payload) {
  if (payload?.type !== 'tool_call' || payload?.kind !== 'mcp') return false;
  return toolNameFromPayload(payload) != null;
}

function resultDataObject(payload) {
  const data = payload?.result?.data;
  return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
}

function mergeApprovalIntoMcpContent(contentText, patch) {
  if (typeof contentText !== 'string' || !contentText.trim().startsWith('{')) return contentText;
  try {
    const parsed = JSON.parse(contentText);
    if (!parsed || typeof parsed !== 'object') return contentText;
    return JSON.stringify({ ...parsed, ...patch }, null, 2);
  } catch {
    return contentText;
  }
}

/** Load candidate session-action tool_call rows for a session approval `request_id`. */
export async function loadSessionActionToolCallRowsForRequest(db, sessionId, requestId) {
  if (!sessionId || !requestId) return [];
  return db('session_messages')
    .where({ session_id: sessionId, type: 'tool_call' })
    .whereRaw('message_json LIKE ?', [`%${requestId}%`])
    .orderBy('id', 'desc');
}

export function findSessionActionToolMessageRow(rows, requestId) {
  if (!requestId) return null;
  for (const row of rows) {
    let payload;
    try {
      payload = JSON.parse(row.message_json || '{}');
    } catch {
      continue;
    }
    if (!isSessionActionToolPayload(payload)) continue;
    const parsed = parseMcpJsonResult(payload.result);
    if (parsed?.request_id === requestId) {
      return { row, payload, parsed, tool: toolNameFromPayload(payload) };
    }
  }
  return null;
}

function buildOutcomeTitle(tool, outcome) {
  if (outcome === 'approved') return `${tool} approved`;
  if (outcome === 'denied') return `${tool} denied`;
  return `${tool} failed`;
}

/**
 * Agent-facing text when a CreateSession / CreateSessionMessage approval resolves.
 */
export function buildSessionActionOutcomeAgentText({
  tool,
  outcome,
  prevData,
  executedResult,
  errorMessage,
}) {
  const requestId =
    typeof prevData?.request_id === 'string' && prevData.request_id ? prevData.request_id : null;
  const summary =
    typeof prevData?.summary === 'string' && prevData.summary ? prevData.summary : null;

  const lines = [`${tool} approval resolved.`, `Outcome: ${outcome}.`];
  if (requestId) lines.push(`request_id: ${requestId}`);
  if (summary) lines.push(`Action: ${summary}`);

  if (outcome === 'denied') {
    lines.push(
      '',
      `The user denied the ${tool} request. No action was taken. Do not retry ${tool} unless the user asks again.`
    );
    return lines.join('\n');
  }

  if (outcome === 'approved') {
    if (tool === 'CreateSession') {
      lines.push('', 'The user approved CreateSession and the session was created successfully.');
      if (executedResult?.sessionId != null) lines.push(`session_id: ${executedResult.sessionId}`);
      if (executedResult?.sessionPath) lines.push(`session_path: ${executedResult.sessionPath}`);
      if (executedResult?.message) lines.push(executedResult.message);
      return lines.join('\n');
    }

    lines.push('', `The user approved ${tool} and the message was processed.`);
    if (executedResult?.session_id != null) lines.push(`session_id: ${executedResult.session_id}`);
    if (executedResult?.agent_id != null) lines.push(`agent_id: ${executedResult.agent_id}`);
    if (executedResult?.message_id != null) lines.push(`message_id: ${executedResult.message_id}`);
    if (executedResult?.queued) lines.push('status: queued for next turn');
    if (executedResult?.scheduled) {
      lines.push(
        `status: scheduled (queued_message_id: ${executedResult.queued_message_id}, send_at: ${executedResult.send_at})`
      );
    }
    return lines.join('\n');
  }

  const err =
    (typeof errorMessage === 'string' && errorMessage.trim()) ||
    (typeof prevData?.error === 'string' && prevData.error.trim()) ||
    'Action execution failed (no error message was recorded).';
  lines.push('', `The user approved ${tool}, but execution failed.`, '', 'Error details:', err);
  return lines.join('\n');
}

/**
 * Post a Baguette user message to the calling agent with the approval outcome.
 */
export async function deliverSessionActionOutcomeToAgent(
  app,
  session,
  { row, tool, prevData, outcome, executedResult, errorMessage }
) {
  if (!session?.id) return { delivered: false };

  const db = app.get('db');
  const agent = row?.agent_id
    ? await getAgentById(db, row.agent_id)
    : await getPrimaryBuilderAgent(db, session.id);
  if (!agent || agent.session_id !== session.id) return { delivered: false };

  const content = buildSessionActionOutcomeAgentText({
    tool,
    outcome,
    prevData,
    executedResult,
    errorMessage,
  });
  const payload = normalizeUserPayloadForStorage({
    type: 'user',
    source: 'baguette',
    subtype: 'baguette',
    title: buildOutcomeTitle(tool, outcome),
    content,
    message: { role: 'user', content },
  });

  try {
    const created = await app.service('messages').create(
      {
        session_id: session.id,
        type: 'user',
        subtype: 'baguette',
        message_json: JSON.stringify(payload),
        ...sessionMessageIdentity(agent),
      },
      { provider: undefined, user: { id: session.user_id } }
    );
    if (created?.queued) return { delivered: true, queued: true };
    return { delivered: true };
  } catch (err) {
    logger.warn(
      { err: err?.message, sessionId: session.id, agentId: agent.id, tool, outcome },
      'Failed to deliver MCP session action approval outcome to agent'
    );
    return { delivered: false, error: err?.message };
  }
}

/**
 * Resolve a pending CreateSession or CreateSessionMessage approval request on a session.
 * Executes the server-persisted pending_action on 'accept', updates the tool_call row,
 * and posts the outcome back to the calling agent. Idempotent if already resolved.
 */
export async function resolveMcpActionApproval(
  app,
  session,
  { requestId, request_id, decision } = {}
) {
  const reqId = typeof requestId === 'string' ? requestId.trim() : String(request_id ?? '').trim();
  if (!session?.id) throw new BadRequest('session is required');
  if (!reqId) throw new BadRequest('request_id is required');
  if (!VALID_DECISIONS.has(decision)) {
    throw new BadRequest('decision must be "accept" or "deny"');
  }

  const db = app.get('db');
  const rows = await loadSessionActionToolCallRowsForRequest(db, session.id, reqId);
  const match = findSessionActionToolMessageRow(rows, reqId);
  if (!match) {
    throw new NotFound('Approval request not found');
  }

  const { row, payload, parsed, tool } = match;
  if (typeof parsed?.approval_outcome === 'string' && parsed.approval_outcome) {
    return {
      ok: true,
      patched: false,
      outcome: parsed.approval_outcome,
      message_id: row.id,
      result: parsed.executed_result ?? null,
      error: parsed.error ?? null,
    };
  }

  let outcome;
  let executedResult = null;
  let errorMessage = null;
  let dataPatch;

  if (decision === 'deny') {
    outcome = 'denied';
    dataPatch = {
      approval_requested: false,
      approval_outcome: 'denied',
    };
  } else {
    const pendingAction = parsed?.pending_action;
    if (
      !pendingAction ||
      typeof pendingAction !== 'object' ||
      !SESSION_ACTION_TOOLS.has(pendingAction.tool)
    ) {
      throw new BadRequest('Pending action payload is missing or invalid');
    }

    try {
      executedResult = await executeCreateSessionMessageAction(app, session.user_id, pendingAction);
      outcome = 'approved';
      dataPatch = {
        approval_requested: false,
        approval_outcome: 'approved',
        ok: true,
        executed_result: executedResult,
      };
    } catch (err) {
      outcome = 'failed';
      errorMessage = err?.message || 'Action execution failed';
      dataPatch = {
        approval_requested: false,
        approval_outcome: 'failed',
        ok: false,
        error: errorMessage,
      };
    }
  }

  const prevData = resultDataObject(payload) ?? {};
  const { content: _envelopeContent, ...prevDataFields } = prevData;
  const nextData = { ...prevDataFields, ...parsed, ...dataPatch };
  const prevResult = payload.result ?? {};
  const nextContent =
    typeof prevResult.content === 'string' && prevResult.content.trim().startsWith('{')
      ? mergeApprovalIntoMcpContent(prevResult.content, dataPatch)
      : JSON.stringify(nextData, null, 2);
  const nextPayload = {
    ...payload,
    result: {
      ...prevResult,
      content: nextContent,
      data: nextData,
    },
  };

  await app
    .service('messages')
    .patch(
      row.id,
      { message_json: JSON.stringify(nextPayload) },
      { provider: undefined, user: { id: session.user_id } }
    );

  await deliverSessionActionOutcomeToAgent(app, session, {
    row,
    tool: tool ?? parsed?.tool ?? 'CreateSession',
    prevData: { ...parsed, ...dataPatch },
    outcome,
    executedResult,
    errorMessage,
  });

  return {
    ok: true,
    patched: true,
    outcome,
    message_id: row.id,
    result: executedResult ?? null,
    error: errorMessage ?? null,
  };
}
