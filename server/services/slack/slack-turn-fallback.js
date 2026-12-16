/**
 * Slack turn-end delivery for approval cards (CreateSession / AskUserQuestions)
 * and a waiting-in-Baguette notice for other approval states (e.g. GitPush).
 */
import logger from '../../logger.js';
import { postMessage } from './slack.js';
import { resetSlackAskUserStateForTests, sendAskUserQuestionsToSlack } from './slack-ask-user.js';
import {
  resetSlackCreateSessionApprovalStateForTests,
  sendCreateSessionApprovalToSlack,
} from './slack-create-session-approval.js';
import {
  extractAskUserQuestionsPayload,
  extractPendingMcpToolApproval,
  integrationSessionUrl,
  isPrimaryBuilder,
  loadTurnMessages,
  parseJsonObject,
} from '../messaging/turn-approval-extractors.js';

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

    const createSessionPayload = extractPendingMcpToolApproval(messages, 'CreateSession');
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
