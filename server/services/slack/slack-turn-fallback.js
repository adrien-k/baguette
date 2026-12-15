/**
 * Slack turn-end delivery for approval cards (CreateSession / AskUserQuestions)
 * and a waiting-in-Baguette notice for other approval states (e.g. GitPush).
 */
import logger from '../../logger.js';
import { PUBLIC_HOST } from '../../config.js';
import { baguetteMcpShortName } from '../../../shared/baguette-mcp-tool-names.js';
import { parseMcpJsonResult } from '../../../shared/parse-mcp-json-result.js';
import { postMessage } from './slack.js';
import { resetSlackAskUserStateForTests, sendAskUserQuestionsToSlack } from './slack-ask-user.js';
import {
  resetSlackCreateSessionApprovalStateForTests,
  sendCreateSessionApprovalToSlack,
} from './slack-create-session-approval.js';

function parseJsonObject(value) {
  if (!value) return null;
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function integrationSessionUrl(integrationId, sessionId) {
  const host = PUBLIC_HOST.replace(/\/+$/, '');
  return `${host}/integrations/${integrationId}/sessions/${sessionId}`;
}

function isPrimaryBuilder(agentRow) {
  if (!agentRow?.id || !agentRow.session_id || !agentRow.is_primary) return false;
  if (agentRow.agent_type && agentRow.agent_type !== 'builder') return false;
  return true;
}

function isAskUserQuestionsToolName(name) {
  if (typeof name !== 'string' || !name) return false;
  const trimmed = name.trim();
  if (trimmed === 'AskUserQuestions' || trimmed === 'mcp_baguette_AskUserQuestions') {
    return true;
  }
  return baguetteMcpShortName(trimmed) === 'AskUserQuestions';
}

function extractAskUserQuestionsPayload(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const row = messages[i];
    const parsed = parseJsonObject(row?.message_json);
    if (!parsed) continue;
    const isToolCall = row?.type === 'tool_call' || parsed.type === 'tool_call';
    if (!isToolCall) continue;
    if (parsed.kind !== 'ask_user' && !isAskUserQuestionsToolName(parsed.name)) continue;

    const questions = parsed.args?.questions ?? parsed.result?.data?.questions;
    if (Array.isArray(questions) && questions.length > 0) {
      return { rowId: row?.id ?? null, questions };
    }
  }
  return null;
}

function extractCreateSessionApprovalPayload(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const row = messages[i];
    const parsed = parseJsonObject(row?.message_json);
    if (!parsed) continue;
    const isToolCall = row?.type === 'tool_call' || parsed.type === 'tool_call';
    if (!isToolCall || parsed.kind !== 'mcp') continue;
    const shortName = baguetteMcpShortName(parsed.name);
    if (shortName !== 'CreateSession' && parsed.args?.tool !== 'CreateSession') continue;

    const data = parseMcpJsonResult(parsed.result);
    if (
      data?.approval_requested === true &&
      typeof data.request_id === 'string' &&
      data.request_id
    ) {
      return { rowId: row?.id ?? null, data };
    }
  }
  return null;
}

async function loadTurnMessages(db, sessionId, agentId, turnId) {
  let query = db('session_messages').where({ session_id: sessionId, agent_id: agentId });
  if (turnId != null) {
    query = query.where({ turn_id: turnId });
  }
  return query.orderBy('id', 'asc');
}

async function resolveSlackTarget(app, session, turnId) {
  if (!session?.integration_id || session.archived_at) return null;
  let slackApp;
  try {
    slackApp = await app.service('admin/slack').get(session.integration_id, {});
  } catch {
    return null;
  }
  if (!slackApp?.bot_token) return null;

  const context = parseJsonObject(session.integration_context_json) || {};
  const channel = context.channel_id || context.chat_id;
  const threadTs = context.thread_ts || context.message_thread_id;
  if (channel && threadTs) {
    return { slackApp, channel: String(channel), threadTs: String(threadTs) };
  }
  const reply = app.get('slackBot')?.replyTarget?.(session.id, turnId);
  if (reply?.channel) {
    return { slackApp, channel: reply.channel, threadTs: reply.threadTs };
  }
  return null;
}

export function resetSlackTurnFallbackStateForTests() {
  resetSlackAskUserStateForTests();
  resetSlackCreateSessionApprovalStateForTests();
}

/**
 * Posts Slack Block Kit cards when a primary builder turn ends on `approval`.
 */
export async function handleSlackTurnTerminal(
  app,
  agentRow,
  _userId,
  { status, active_turn_id } = {}
) {
  if (!isPrimaryBuilder(agentRow) || status !== 'approval') return;

  const db = app.get('db');
  const session = await db('sessions').where({ id: agentRow.session_id }).first();
  const integration = session?.integration_id
    ? await db('integrations').where({ id: session.integration_id }).first()
    : null;
  if (!session || integration?.type !== 'slack') return;

  const turnId = active_turn_id ?? agentRow.active_turn_id ?? null;
  const target = await resolveSlackTarget(app, session, turnId);
  if (!target) return;

  const messages = await loadTurnMessages(db, agentRow.session_id, agentRow.id, turnId);
  const sessionUrl = integrationSessionUrl(session.integration_id, session.id);

  try {
    const askUserPayload = extractAskUserQuestionsPayload(messages);
    if (askUserPayload) {
      const sent = await sendAskUserQuestionsToSlack(target, {
        sessionId: session.id,
        agentId: agentRow.id,
        userId: session.user_id,
        toolCallRowId: askUserPayload.rowId,
        questions: askUserPayload.questions,
        sessionUrl,
      });
      if (sent) return;
    }

    const createSessionPayload = extractCreateSessionApprovalPayload(messages);
    if (createSessionPayload) {
      const sent = await sendCreateSessionApprovalToSlack(target, {
        sessionId: session.id,
        userId: session.user_id,
        toolCallRowId: createSessionPayload.rowId,
        data: createSessionPayload.data,
        sessionUrl,
      });
      if (sent) return;
    }

    await postMessage(target.slackApp.bot_token, {
      channel: target.channel,
      threadTs: target.threadTs,
      text: `⏸️ Session is waiting for your input in Baguette:\n${sessionUrl}`,
    });
  } catch (err) {
    logger.warn(
      { sessionId: session.id, err: err?.message },
      'slack: failed to post approval card'
    );
  }
}
