/**
 * Slack Block Kit Approve / Reject buttons for `CreateSession` approvals.
 *
 * Shared applyCreateSessionApproval stays generic; this module posts and resolves
 * Slack-only buttons.
 */
import logger from '../../logger.js';
import { applyCreateSessionApproval } from '../create-session-approval.js';
import { postBlocks, postEphemeral, updateMessage } from './slack.js';

const ACTION_PREFIX = 'cs';
const MAX_PENDING_APPROVALS = 500;
const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

let nextFallbackPromptId = 1;

/** @type {Map<string, object>} */
const pendingApprovals = new Map();

export function resetSlackCreateSessionApprovalStateForTests() {
  pendingApprovals.clear();
  nextFallbackPromptId = 1;
}

function prunePendingApprovals() {
  const now = Date.now();
  for (const [key, entry] of pendingApprovals) {
    if (now - entry.createdAt > APPROVAL_TTL_MS) {
      pendingApprovals.delete(key);
    }
  }
  while (pendingApprovals.size >= MAX_PENDING_APPROVALS) {
    const oldest = pendingApprovals.keys().next().value;
    if (oldest === undefined) break;
    pendingApprovals.delete(oldest);
  }
}

export function parseCreateSessionActionId(actionId) {
  if (typeof actionId !== 'string') return null;
  const match = /^cs:([^:]+):(approve|reject)$/.exec(actionId.trim());
  if (!match) return null;
  return { promptId: match[1], decision: match[2] };
}

function truncatePrompt(text, maxLen = 240) {
  const cleaned = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

function formatCreateSessionApprovalText(data, sessionUrl) {
  const lines = ['*CreateSession approval requested*', ''];
  if (data.is_global) {
    lines.push('• Type: Global session');
  } else {
    const repo = data.repo_full_name || 'unknown repo';
    const base = data.base_branch ? ` (base: ${data.base_branch})` : '';
    lines.push(`• Repo: ${repo}${base}`);
  }
  if (data.branch_name) {
    lines.push(`• Branch: ${data.branch_name}`);
  }
  if (data.agent_sdk || data.model) {
    const modelStr = [data.agent_sdk, data.model].filter(Boolean).join(' / ');
    lines.push(`• Model: ${modelStr}`);
  }
  const promptPreview = truncatePrompt(data.initial_prompt);
  if (promptPreview) {
    lines.push(`• Prompt: ${promptPreview}`);
  }
  if (sessionUrl) {
    lines.push('', sessionUrl);
  }
  return lines.join('\n');
}

function buildApprovalBlocks(promptId, text) {
  return [
    {
      type: 'section',
      text: { type: 'mrkdwn', text },
    },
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
  prunePendingApprovals();

  const promptId = toolCallRowId != null ? String(toolCallRowId) : `cs${nextFallbackPromptId++}`;
  const text = formatCreateSessionApprovalText(data, sessionUrl);

  pendingApprovals.set(promptId, {
    promptId,
    sessionId,
    userId,
    requestId: data.request_id,
    baseText: text,
    resolved: false,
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

  entry.resolving = true;
  let result;
  try {
    result = await applyCreateSessionApproval(app, session, {
      requestId: entry.requestId,
      decision,
    });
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
  } finally {
    entry.resolving = false;
  }

  entry.resolved = true;

  let statusLine = '✓ Approved';
  if (result.approval_outcome === 'created') {
    statusLine =
      result.session_id != null ? `✓ Approved (Session #${result.session_id})` : '✓ Approved';
  } else if (result.approval_outcome === 'canceled') {
    statusLine = '✗ Rejected';
  } else {
    statusLine = `⚠️ Failed: ${result.error_message || 'Unknown error'}`;
  }

  if (channel && messageTs && slackApp.bot_token) {
    await updateResolvedApprovalMessage(slackApp.bot_token, {
      channel,
      ts: messageTs,
      baseText: entry.baseText,
      statusLine,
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
