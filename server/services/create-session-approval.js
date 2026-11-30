import { BadRequest } from 'feathers/errors';
import { baguetteMcpShortName } from '../../shared/baguette-mcp-tool-names.js';
import { parseMcpJsonResult } from '../../shared/parse-mcp-json-result.js';
import logger from '../logger.js';
import { createApprovedSession } from './mcp/tools/create-session.js';
import { getAgentById } from './agents-db.js';
import {
  sessionMessageIdentity,
  buildCreateSessionOutcomeMessageJson,
} from './feathers/message-create-fields.js';

const RESOLVED_OUTCOMES = new Set(['created', 'canceled', 'failed']);

function isCreateSessionToolPayload(payload) {
  if (payload?.type !== 'tool_call' || payload?.kind !== 'mcp') return false;
  const short = baguetteMcpShortName(payload.name);
  const argTool = payload.args?.tool;
  return short === 'CreateSession' || argTool === 'CreateSession';
}

function createSessionResultData(payload) {
  return parseMcpJsonResult(payload?.result) ?? {};
}

export async function loadCreateSessionToolCallRowsForRequest(db, sessionId, requestId) {
  if (!sessionId || !requestId) return [];
  return db('session_messages')
    .where({ session_id: sessionId, type: 'tool_call' })
    .whereRaw('message_json LIKE ?', [`%${requestId}%`])
    .orderBy('id', 'desc');
}

export function findCreateSessionToolMessageRow(rows, requestId) {
  if (!requestId) return null;
  for (const row of rows) {
    let payload;
    try {
      payload = JSON.parse(row.message_json || '{}');
    } catch {
      continue;
    }
    if (!isCreateSessionToolPayload(payload)) continue;
    const parsed = parseMcpJsonResult(payload.result);
    if (parsed?.request_id === requestId) return { row, payload, data: parsed };
  }
  return null;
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

function outcomeText(outcome, data, errorMessage) {
  const lines = ['CreateSession approval resolved.', `Outcome: ${outcome}.`];
  if (data?.request_id) lines.push(`request_id: ${data.request_id}`);
  if (data?.is_global) lines.push('Kind: global session');
  else lines.push('Kind: repo session');
  if (data?.repo_full_name) lines.push(`Repository: ${data.repo_full_name}`);
  if (data?.base_branch) lines.push(`Base branch: ${data.base_branch}`);
  if (data?.model) lines.push(`Model: ${data.model}`);
  if (data?.agent_sdk) lines.push(`Agent SDK: ${data.agent_sdk}`);
  if (data?.session_path) lines.push(`Session: ${data.session_path}`);

  if (outcome === 'created') {
    lines.push(
      '',
      'The user approved this session and it was created. Do not call CreateSession again for the same work unless the user asks.'
    );
    return lines.join('\n');
  }
  if (outcome === 'canceled') {
    lines.push(
      '',
      'The user rejected this new session. Nothing was created. Do not retry CreateSession unless the user asks again.'
    );
    return lines.join('\n');
  }
  const err =
    (typeof errorMessage === 'string' && errorMessage.trim()) ||
    (typeof data?.error === 'string' && data.error.trim()) ||
    'Create session failed (no error message was recorded).';
  lines.push(
    '',
    'The user approved the session, but creating it failed.',
    '',
    'Error details:',
    err
  );
  return lines.join('\n');
}

async function deliverCreateSessionOutcome(app, session, { row, data, outcome, errorMessage }) {
  if (!session?.id || !row?.agent_id) return { delivered: false };
  const db = app.get('db');
  const agent = await getAgentById(db, row.agent_id);
  if (!agent || agent.session_id !== session.id) return { delivered: false };

  const content = outcomeText(outcome, data, errorMessage);
  const message_json = buildCreateSessionOutcomeMessageJson(content, {
    outcome,
    request_id: data?.request_id ?? null,
    session_id: data?.session_id ?? null,
    session_path: data?.session_path ?? null,
    model: data?.model ?? null,
    agent_sdk: data?.agent_sdk ?? null,
    is_global: data?.is_global === true,
    repo_full_name: data?.repo_full_name ?? null,
    base_branch: data?.base_branch ?? null,
    ok: outcome === 'created',
    ...(outcome === 'failed' && errorMessage ? { error: errorMessage } : {}),
  });

  try {
    const created = await app.service('messages').create(
      {
        session_id: session.id,
        type: 'user',
        subtype: 'create_session_outcome',
        message_json,
        ...sessionMessageIdentity(agent),
      },
      { provider: undefined, user: { id: session.user_id } }
    );
    if (created?.queued) return { delivered: true, queued: true };
    return { delivered: true };
  } catch (err) {
    logger.warn(
      { err: err?.message, sessionId: session.id, agentId: row.agent_id, outcome },
      'Failed to deliver CreateSession outcome message to agent'
    );
    return { delivered: false, error: err?.message };
  }
}

async function persistCreateSessionApproval(
  app,
  session,
  match,
  patch,
  { notify, outcome, errorMessage }
) {
  const { row, payload, data } = match;
  const nextData = { ...data, ...patch };
  const prevResult = payload.result ?? {};
  const contentText =
    prevResult?.content?.[0]?.text ??
    (typeof prevResult?.content === 'string' ? prevResult.content : null);
  const nextContentText = mergeApprovalIntoMcpContent(contentText, patch);
  const nextResult = { ...prevResult };
  if (Array.isArray(prevResult.content) && prevResult.content[0]) {
    nextResult.content = [{ ...prevResult.content[0], text: nextContentText }];
  } else if (typeof prevResult.content === 'string') {
    nextResult.content = nextContentText;
  }
  if (prevResult.data && typeof prevResult.data === 'object') {
    nextResult.data = { ...prevResult.data, ...patch };
  }
  const nextPayload = { ...payload, result: nextResult };

  await app
    .service('messages')
    .patch(
      row.id,
      { message_json: JSON.stringify(nextPayload) },
      { provider: undefined, user: { id: session.user_id } }
    );

  let agent_notify = { delivered: false };
  if (notify) {
    try {
      agent_notify = await deliverCreateSessionOutcome(app, session, {
        row,
        data: nextData,
        outcome,
        errorMessage: errorMessage ?? null,
      });
    } catch (err) {
      agent_notify = { delivered: false, error: err?.message };
    }
  }
  return { patched: true, message_id: row.id, data: nextData, agent_notify };
}

function alreadyResolved(data) {
  return {
    ok: data.approval_outcome !== 'failed',
    approval_outcome: data.approval_outcome,
    session_id: data.session_id ?? null,
    session_path: data.session_path ?? null,
    error: data.error ?? null,
    already: true,
  };
}

/**
 * Approve or reject a CreateSession card on the caller session.
 * The session is created from the stored tool result, not from client-supplied fields.
 */
export async function applyCreateSessionApproval(app, session, { requestId, decision }) {
  if (!session?.id) throw new BadRequest('Session id is required');
  if (!requestId || typeof requestId !== 'string') throw new BadRequest('request_id is required');
  if (decision !== 'approve' && decision !== 'reject') {
    throw new BadRequest('decision must be approve or reject');
  }

  const db = app.get('db');
  const rows = await loadCreateSessionToolCallRowsForRequest(db, session.id, requestId);
  const match = findCreateSessionToolMessageRow(rows, requestId);
  if (!match) throw new BadRequest('CreateSession approval request was not found');

  const current = createSessionResultData(match.payload);
  if (RESOLVED_OUTCOMES.has(current.approval_outcome) || current.approval_outcome === 'creating') {
    return alreadyResolved(current);
  }

  if (decision === 'reject') {
    const saved = await persistCreateSessionApproval(
      app,
      session,
      { ...match, data: current },
      {
        approval_requested: false,
        approval_outcome: 'canceled',
        message: 'The user rejected this new session.',
      },
      { notify: true, outcome: 'canceled' }
    );
    return { ok: true, approval_outcome: 'canceled', agent_notify: saved.agent_notify };
  }

  await persistCreateSessionApproval(
    app,
    session,
    { ...match, data: current },
    { approval_requested: false, approval_outcome: 'creating' },
    { notify: false, outcome: 'creating' }
  );

  let created;
  try {
    const fullUser = await app.service('users').get(session.user_id, {});
    created = await createApprovedSession(
      app,
      { provider: undefined, user: fullUser },
      fullUser,
      current,
      { callerSession: session, callerAgentId: match.row.agent_id }
    );
  } catch (err) {
    await persistCreateSessionApproval(
      app,
      session,
      { ...match, data: current },
      {
        approval_requested: false,
        approval_outcome: 'failed',
        ok: false,
        error: err.message,
        message: err.message,
      },
      { notify: true, outcome: 'failed', errorMessage: err.message }
    );
    throw new BadRequest(err.message);
  }

  const sessionPath = `/sessions/${created.session.id}`;
  const message = created.warning
    ? `Session created: ${sessionPath}. ${created.warning}`
    : `Session created: ${sessionPath}`;
  const saved = await persistCreateSessionApproval(
    app,
    session,
    { ...match, data: current },
    {
      approval_requested: false,
      approval_outcome: 'created',
      ok: true,
      session_id: created.session.id,
      session_path: sessionPath,
      message,
    },
    { notify: true, outcome: 'created' }
  );
  return {
    ok: true,
    approval_outcome: 'created',
    session_id: created.session.id,
    session_path: sessionPath,
    message,
    agent_notify: saved.agent_notify,
  };
}
