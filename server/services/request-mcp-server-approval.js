import { BadRequest } from 'feathers/errors';
import { baguetteMcpShortName } from '../../shared/baguette-mcp-tool-names.js';
import { parseMcpJsonResult } from '../../shared/parse-mcp-json-result.js';
import logger from '../logger.js';
import { getAgentById } from './agents-db.js';
import {
  sessionMessageIdentity,
  buildRequestMcpServerOutcomeMessageJson,
} from './feathers/message-create-fields.js';
import {
  attachMcpServerToSession,
  loadOwnedMcpServer,
  publicMcpServerSummary,
  sessionHasMcpServer,
} from './mcp/tools/request-mcp-server.js';

const RESOLVED_OUTCOMES = new Set(['approved', 'rejected', 'failed', 'attaching']);

function isRequestMcpServerToolPayload(payload) {
  if (payload?.type !== 'tool_call' || payload?.kind !== 'mcp') return false;
  const short = baguetteMcpShortName(payload.name);
  const argTool = payload.args?.tool;
  return short === 'RequestMcpServer' || argTool === 'RequestMcpServer';
}

export async function loadRequestMcpServerToolCallRows(db, sessionId, requestId) {
  if (!sessionId || !requestId) return [];
  return db('session_messages')
    .where({ session_id: sessionId, type: 'tool_call' })
    .whereRaw('message_json LIKE ?', [`%${requestId}%`])
    .orderBy('id', 'desc');
}

export function findRequestMcpServerToolMessageRow(rows, requestId) {
  if (!requestId) return null;
  for (const row of rows) {
    let payload;
    try {
      payload = JSON.parse(row.message_json || '{}');
    } catch {
      continue;
    }
    if (!isRequestMcpServerToolPayload(payload)) continue;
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
  const lines = ['RequestMcpServer approval resolved.', `Outcome: ${outcome}.`];
  if (data?.request_id) lines.push(`request_id: ${data.request_id}`);
  if (data?.name) lines.push(`Server: ${data.name}`);
  if (data?.url) lines.push(`URL: ${data.url}`);

  if (outcome === 'approved') {
    lines.push(
      '',
      'The user approved attaching this MCP server. It is on for this session and attaches on the next agent turn, not this one.'
    );
    if (data?.transport === 'sse' || data?.pi_note) {
      lines.push('Pi sessions skip SSE servers; Claude and Cursor still attach them.');
    }
    return lines.join('\n');
  }
  if (outcome === 'rejected') {
    lines.push(
      '',
      'The user rejected attaching this MCP server. It was not attached. Do not retry RequestMcpServer unless the user asks again.'
    );
    return lines.join('\n');
  }
  const err =
    (typeof errorMessage === 'string' && errorMessage.trim()) ||
    (typeof data?.error === 'string' && data.error.trim()) ||
    'Attaching the MCP server failed (no error message was recorded).';
  lines.push(
    '',
    'The user approved attaching the MCP server, but it failed.',
    '',
    'Error details:',
    err
  );
  return lines.join('\n');
}

async function deliverRequestMcpServerOutcome(app, session, { row, data, outcome, errorMessage }) {
  if (!session?.id || !row?.agent_id) return { delivered: false };
  const db = app.get('db');
  const agent = await getAgentById(db, row.agent_id);
  if (!agent || agent.session_id !== session.id) return { delivered: false };

  const content = outcomeText(outcome, data, errorMessage);
  const message_json = buildRequestMcpServerOutcomeMessageJson(content, {
    outcome,
    request_id: data?.request_id ?? null,
    server_id: data?.server_id ?? null,
    name: data?.name ?? null,
    url: data?.url ?? null,
    ok: outcome === 'approved',
    ...(outcome === 'failed' && errorMessage ? { error: errorMessage } : {}),
  });

  try {
    const created = await app.service('messages').create(
      {
        session_id: session.id,
        type: 'user',
        subtype: 'request_mcp_server_outcome',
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
      'Failed to deliver RequestMcpServer outcome message to agent'
    );
    return { delivered: false, error: err?.message };
  }
}

async function persistRequestMcpServerApproval(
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
      agent_notify = await deliverRequestMcpServerOutcome(app, session, {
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
    server_id: data.server_id ?? null,
    name: data.name ?? null,
    error: data.error ?? null,
    already: true,
  };
}

/**
 * Approve or reject a RequestMcpServer card.
 * The server id comes from the stored tool result, not from the client.
 */
export async function applyRequestMcpServerApproval(app, session, { requestId, decision }) {
  if (!session?.id) throw new BadRequest('Session id is required');
  if (!requestId || typeof requestId !== 'string') throw new BadRequest('request_id is required');
  if (decision !== 'approve' && decision !== 'reject') {
    throw new BadRequest('decision must be approve or reject');
  }

  const db = app.get('db');
  const rows = await loadRequestMcpServerToolCallRows(db, session.id, requestId);
  const match = findRequestMcpServerToolMessageRow(rows, requestId);
  if (!match) throw new BadRequest('RequestMcpServer approval request was not found');

  const current = parseMcpJsonResult(match.payload.result) ?? {};
  if (RESOLVED_OUTCOMES.has(current.approval_outcome)) {
    return alreadyResolved(current);
  }

  const stored = { ...match, data: current };

  if (decision === 'reject') {
    const saved = await persistRequestMcpServerApproval(
      app,
      session,
      stored,
      {
        approval_requested: false,
        approval_outcome: 'rejected',
        message: 'The user rejected attaching this MCP server.',
      },
      { notify: true, outcome: 'rejected' }
    );
    return { ok: true, approval_outcome: 'rejected', agent_notify: saved.agent_notify };
  }

  await persistRequestMcpServerApproval(
    app,
    session,
    stored,
    { approval_requested: false, approval_outcome: 'attaching' },
    { notify: false, outcome: 'attaching' }
  );

  const serverName = typeof current.name === 'string' && current.name ? current.name : 'MCP server';
  let attached;
  try {
    const server = await loadOwnedMcpServer(db, session.user_id, current.server_id);
    if (!server) {
      throw new BadRequest(`MCP server "${serverName}" is no longer available to this user.`);
    }
    const fresh = await db('sessions').where({ id: session.id }).first();
    if (!sessionHasMcpServer(fresh, server.id)) {
      await attachMcpServerToSession(app, session, server.id);
    }
    attached = publicMcpServerSummary(server);
  } catch (err) {
    const errorMessage = err?.message || 'Failed to attach MCP server';
    await persistRequestMcpServerApproval(
      app,
      session,
      stored,
      {
        approval_requested: false,
        approval_outcome: 'failed',
        ok: false,
        error: errorMessage,
        message: errorMessage,
      },
      { notify: true, outcome: 'failed', errorMessage }
    );
    throw new BadRequest(errorMessage);
  }

  const saved = await persistRequestMcpServerApproval(
    app,
    session,
    stored,
    {
      approval_requested: false,
      approval_outcome: 'approved',
      ok: true,
      session_enabled: true,
      attaches_next_turn: true,
      server_id: attached.id,
      name: attached.name,
      transport: attached.transport,
      url: attached.url,
      description: attached.description,
      message: `MCP server "${attached.name}" will attach on the next turn.`,
    },
    { notify: true, outcome: 'approved' }
  );
  return {
    ok: true,
    approval_outcome: 'approved',
    server_id: attached.id,
    name: attached.name,
    session_enabled: true,
    attaches_next_turn: true,
    agent_notify: saved.agent_notify,
  };
}
