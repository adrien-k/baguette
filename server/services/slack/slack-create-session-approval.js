/**
 * Slack Block Kit Approve / Reject buttons for `CreateSession` approvals.
 *
 * Shared applyCreateSessionApproval stays generic; this module posts and resolves
 * Slack-only buttons.
 */
import logger from '../../logger.js';
import { applyCreateSessionApproval } from '../create-session-approval.js';
import { createPendingPromptStore } from '../messaging/pending-prompt-store.js';
import {
  describeCreateSessionOutcome,
  formatCreateSessionApprovalText,
} from '../messaging/turn-approval-extractors.js';
import { postBlocks, postEphemeral, updateMessage } from './slack.js';

const ACTION_PREFIX = 'cs';
const pendingApprovals = createPendingPromptStore({ idPrefix: 'cs' });

export function resetSlackCreateSessionApprovalStateForTests() {
  pendingApprovals.reset();
}

export function parseCreateSessionActionId(actionId) {
  if (typeof actionId !== 'string') return null;
  const match = /^cs:([^:]+):(approve|reject)$/.exec(actionId.trim());
  if (!match) return null;
  return { promptId: match[1], decision: match[2] };
}

function buildApprovalBlocks(promptId, text) {
  return [
    { type: 'section', text: { type: 'mrkdwn', text } },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: '✅ Approve' },
          style: 'primary',
          action_id: `${ACTION_PREFIX}:${promptId}:approve`,
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: '❌ Reject' },
          style: 'danger',
          action_id: `${ACTION_PREFIX}:${promptId}:reject`,
        },
      ],
    },
  ];
}

/**
 * Posts a CreateSession approval card to Slack with Approve / Reject buttons.
 */
export async function sendCreateSessionApprovalToSlack(
  target,
  { sessionId, userId, toolCallRowId, data, sessionUrl } = {}
) {
  if (!data?.request_id || !target?.slackApp?.bot_token || !target.channel) return false;

  const promptId = pendingApprovals.allocateId(toolCallRowId);
  const text = formatCreateSessionApprovalText(
    data,
    sessionUrl,
    '*CreateSession approval requested*'
  );
  pendingApprovals.set(promptId, {
    promptId,
    sessionId,
    userId,
    requestId: data.request_id,
    baseText: text,
    resolved: false,
    resolving: false,
    createdAt: Date.now(),
  });

  await postBlocks(target.slackApp.bot_token, {
    channel: target.channel,
    threadTs: target.threadTs,
    text,
    blocks: buildApprovalBlocks(promptId, text),
  });
  return true;
}

async function updateResolvedApprovalMessage(token, { channel, ts, baseText, statusLine }) {
  if (!ts) return;
  const updatedText = `${baseText}\n\n${statusLine}`;
  await updateMessage(token, {
    channel,
    ts,
    text: updatedText,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: updatedText } }],
  }).catch((err) => {
    logger.warn({ err: err?.message, channel }, 'slack: failed to update CreateSession card');
  });
}

/**
 * Handles a Slack `block_actions` click for CreateSession Approve / Reject.
 * Returns `null` if the action is not a CreateSession button.
 */
export async function handleCreateSessionBlockAction(app, slackApp, payload, action) {
  const parsed = parseCreateSessionActionId(action?.action_id);
  if (!parsed) return null;

  const { promptId, decision } = parsed;
  const entry = pendingApprovals.get(promptId);
  const channel = payload.channel?.id ?? payload.container?.channel_id ?? null;
  const messageTs = payload.message?.ts ?? payload.container?.message_ts ?? null;
  const slackUserId = payload.user?.id;

  const ephemeral = (text) => {
    if (!channel || !slackUserId || !slackApp?.bot_token) return;
    return postEphemeral(slackApp.bot_token, {
      channel,
      user: slackUserId,
      text,
      threadTs: payload.message?.thread_ts,
    }).catch(() => {});
  };

  if (!entry || entry.resolved) {
    await ephemeral('This approval request has already been resolved or expired.');
    return { action: 'ignored', reason: 'expired_callback' };
  }

  if (entry.resolving) {
    await ephemeral('This approval request is already being processed.');
    return { action: 'ignored', reason: 'in_progress' };
  }

  const db = app.get('db');
  const session = await db('sessions').where({ id: entry.sessionId }).first();
  if (!session) {
    entry.resolved = true;
    await ephemeral('Session no longer exists.');
    return { action: 'ignored', reason: 'missing_session' };
  }

  const ownerLink = await db('slack_user_links')
    .where({ integration_id: slackApp.id, user_id: session.user_id })
    .first();
  if (!ownerLink || ownerLink.slack_user_id !== slackUserId) {
    await ephemeral('You are not authorized to resolve this approval.');
    return { action: 'ignored', reason: 'unauthorized_user' };
  }

  let result;
  try {
    const locked = await pendingApprovals.resolveOnce(promptId, () =>
      applyCreateSessionApproval(app, session, {
        requestId: entry.requestId,
        decision,
      })
    );
    if (!locked.ok) {
      await ephemeral('This approval request is already being processed.');
      return { action: 'ignored', reason: 'in_progress' };
    }
    result = locked.result;
  } catch (err) {
    const errorMessage = err?.message || 'Unknown error';
    if (channel && messageTs && slackApp.bot_token) {
      await updateResolvedApprovalMessage(slackApp.bot_token, {
        channel,
        ts: messageTs,
        baseText: entry.baseText,
        statusLine: `⚠️ Failed: ${errorMessage}`,
      });
    }
    return {
      action: 'create_session_failed',
      session_id: entry.sessionId,
      request_id: entry.requestId,
      error: errorMessage,
    };
  }

  const described = describeCreateSessionOutcome(result);
  if (channel && messageTs && slackApp.bot_token) {
    await updateResolvedApprovalMessage(slackApp.bot_token, {
      channel,
      ts: messageTs,
      baseText: entry.baseText,
      statusLine: described.statusLine,
    });
  }

  return {
    action: 'create_session_resolved',
    session_id: entry.sessionId,
    request_id: entry.requestId,
    approval_outcome: result.approval_outcome,
    created_session_id: result.session_id ?? null,
  };
}
