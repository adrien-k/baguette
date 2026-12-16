/**
 * Slack Block Kit buttons for `AskUserQuestions`.
 *
 * Renders each question's options as Slack buttons and resolves clicks into
 * `ask_user_answer` session messages.
 */
import logger from '../../logger.js';
import {
  applyAskUserChoice,
  dispatchAskUserAnswer,
  initAskUserQuestionState,
  normalizeAskUserQuestions,
  parseAskUserChoice,
} from '../messaging/ask-user-state.js';
import { createPendingPromptStore } from '../messaging/pending-prompt-store.js';
import { postBlocks, postEphemeral, updateMessage } from './slack.js';

const ACTION_PREFIX = 'auq';
const pendingPrompts = createPendingPromptStore({ idPrefix: 'p' });

export function resetSlackAskUserStateForTests() {
  pendingPrompts.reset();
}

function buildActionId(promptId, qIdx, action) {
  return `${ACTION_PREFIX}:${promptId}:${qIdx}:${action}`;
}

export function parseAskUserActionId(actionId) {
  return parseAskUserChoice(actionId);
}

function formatQuestionText(question, { includeFooterUrl } = {}) {
  const lines = [];
  if (question.header && question.header !== question.question) {
    lines.push(`*[${question.header}]*`);
  }
  lines.push(question.question);
  if (question.multiSelect && question.options.length > 0) {
    lines.push('_(Select all that apply, then tap Done)_');
  }
  if (question.options.length > 0) {
    for (const opt of question.options) {
      lines.push(opt.description ? `• ${opt.label} — ${opt.description}` : `• ${opt.label}`);
    }
  } else {
    lines.push('Reply in chat to answer.');
  }
  if (includeFooterUrl) lines.push('', includeFooterUrl);
  return lines.join('\n');
}

function buildQuestionBlocks(promptId, qIdx, question, state, text) {
  const blocks = [{ type: 'section', text: { type: 'mrkdwn', text } }];
  if (!question.options.length) return blocks;
  const elements = question.options.map((opt, optIdx) => {
    let label = opt.label;
    if (question.multiSelect) {
      const mark = state.selected.has(optIdx) ? '☑️' : '☐';
      label = `${mark} ${opt.label}`;
    }
    return {
      type: 'button',
      text: { type: 'plain_text', text: label.slice(0, 75) },
      action_id: buildActionId(promptId, qIdx, optIdx),
    };
  });
  if (question.multiSelect) {
    const count = state.selected.size;
    elements.push({
      type: 'button',
      text: {
        type: 'plain_text',
        text: count > 0 ? `✅ Done (${count} selected)` : '✅ Done',
      },
      style: 'primary',
      action_id: buildActionId(promptId, qIdx, 'done'),
    });
  }
  for (let i = 0; i < elements.length; i += 5) {
    blocks.push({ type: 'actions', elements: elements.slice(i, i + 5) });
  }
  return blocks;
}

/**
 * Sends AskUserQuestions prompts to Slack with Block Kit buttons.
 */
export async function sendAskUserQuestionsToSlack(
  target,
  { sessionId, agentId, userId, toolCallRowId, questions, sessionUrl } = {}
) {
  const normalized = normalizeAskUserQuestions(questions);
  if (normalized.length === 0 || !target?.slackApp?.bot_token || !target.channel) return false;

  const promptId = pendingPrompts.allocateId(toolCallRowId);
  const states = normalized.map((q) => ({
    ...initAskUserQuestionState(q),
    messageTs: null,
    channel: target.channel,
    baseText: '',
  }));
  const entry = {
    promptId,
    sessionId,
    agentId,
    userId,
    questions: normalized,
    states,
    answered: false,
    createdAt: Date.now(),
  };
  pendingPrompts.set(promptId, entry);

  for (let qIdx = 0; qIdx < normalized.length; qIdx += 1) {
    const q = normalized[qIdx];
    const state = states[qIdx];
    const isLast = qIdx === normalized.length - 1;
    const text = formatQuestionText(q, { includeFooterUrl: isLast ? sessionUrl : null });
    const posted = await postBlocks(target.slackApp.bot_token, {
      channel: target.channel,
      threadTs: target.threadTs,
      text,
      blocks: buildQuestionBlocks(promptId, qIdx, q, state, text),
    });
    state.baseText = text;
    state.messageTs = posted?.ts ?? null;
  }
  return true;
}

async function updateAnsweredMessage(token, { channel, ts, state, selectedText }) {
  if (!ts) return;
  const updatedText = `${state.baseText}\n\n✓ Selected: ${selectedText}`;
  await updateMessage(token, {
    channel,
    ts,
    text: updatedText,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: updatedText } }],
  }).catch((err) => {
    logger.warn({ err: err?.message, channel }, 'slack: failed to update AskUserQuestions card');
  });
}

/**
 * Handles a Slack `block_actions` click for AskUserQuestions.
 * Returns `null` if the action is not an AskUserQuestions button.
 * Authorization includes the session owner link and per-session allowed users.
 */
export async function handleAskUserBlockAction(app, slackApp, payload, action) {
  const parsed = parseAskUserActionId(action?.action_id);
  if (!parsed) return null;

  const { promptId, qIdx, action: choice } = parsed;
  const entry = pendingPrompts.get(promptId);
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

  if (!entry || entry.answered) {
    await ephemeral('This question has already been answered or expired.');
    return { action: 'ignored', reason: 'expired_callback' };
  }

  const db = app.get('db');
  const session = await db('sessions').where({ id: entry.sessionId }).first();
  const ownerLink = session
    ? await db('slack_user_links')
        .where({ integration_id: slackApp.id, user_id: session.user_id })
        .first()
    : null;
  const isOwner = Boolean(ownerLink && ownerLink.slack_user_id === slackUserId);
  let isAllowed = false;
  if (!isOwner && session) {
    const allowed = await db('slack_session_allowed_users')
      .where({ session_id: session.id, slack_user_id: slackUserId })
      .first();
    isAllowed = Boolean(allowed);
  }
  if (!isOwner && !isAllowed) {
    await ephemeral('You are not authorized to answer this question.');
    return { action: 'ignored', reason: 'unauthorized_user' };
  }

  const question = entry.questions[qIdx];
  const state = entry.states[qIdx];
  if (!question || !state) {
    await ephemeral('Invalid question option.');
    return { action: 'ignored', reason: 'invalid_question_index' };
  }
  if (state.confirmed) {
    await ephemeral('This question has already been answered.');
    return { action: 'ignored', reason: 'already_confirmed' };
  }

  const outcome = applyAskUserChoice(question, state, choice);
  if (outcome.type === 'invalid_option') {
    await ephemeral('Invalid option.');
    return { action: 'ignored', reason: 'invalid_option_index' };
  }
  if (outcome.type === 'incomplete') {
    await ephemeral('Please select at least one option.');
    return { action: 'ask_user_incomplete', session_id: entry.sessionId, question_index: qIdx };
  }
  if (outcome.type === 'toggled') {
    if (channel && messageTs && slackApp.bot_token) {
      await updateMessage(slackApp.bot_token, {
        channel,
        ts: messageTs,
        text: state.baseText,
        blocks: buildQuestionBlocks(promptId, qIdx, question, state, state.baseText),
      }).catch((err) => {
        logger.warn(
          { err: err?.message, sessionId: entry.sessionId },
          'slack: failed to update multi-select buttons'
        );
      });
    }
    return { action: 'ask_user_toggled', session_id: entry.sessionId, question_index: qIdx };
  }

  if (channel && messageTs && slackApp.bot_token) {
    await updateAnsweredMessage(slackApp.bot_token, {
      channel,
      ts: messageTs,
      state,
      selectedText: outcome.selectedText,
    });
  }

  if (!entry.states.every((s) => s.confirmed)) {
    return { action: 'ask_user_partial', session_id: entry.sessionId, question_index: qIdx };
  }

  const owner = session ? await app.service('users').get(session.user_id, {}) : null;
  const answers = await dispatchAskUserAnswer(app, entry, owner);
  return { action: 'ask_user_answered', session_id: entry.sessionId, answers };
}
