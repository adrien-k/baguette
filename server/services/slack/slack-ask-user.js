/**
 * Slack Block Kit buttons for `AskUserQuestions`.
 *
 * Renders each question's options as Slack buttons and resolves clicks into
 * `ask_user_answer` session messages.
 */
import logger from '../../logger.js';
import { postBlocks, postEphemeral, updateMessage } from './slack.js';

const ACTION_PREFIX = 'auq';
const MAX_PENDING_PROMPTS = 500;
const PROMPT_TTL_MS = 24 * 60 * 60 * 1000;

let nextFallbackPromptId = 1;

/** @type {Map<string, object>} */
const pendingPrompts = new Map();

export function resetSlackAskUserStateForTests() {
  pendingPrompts.clear();
  nextFallbackPromptId = 1;
}

function prunePendingPrompts() {
  const now = Date.now();
  for (const [key, entry] of pendingPrompts) {
    if (now - entry.createdAt > PROMPT_TTL_MS) {
      pendingPrompts.delete(key);
    }
  }
  while (pendingPrompts.size >= MAX_PENDING_PROMPTS) {
    const oldest = pendingPrompts.keys().next().value;
    if (oldest === undefined) break;
    pendingPrompts.delete(oldest);
  }
}

function normalizeAskUserQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  const normalized = [];
  for (const q of questions) {
    if (!q || typeof q.question !== 'string' || !q.question.trim()) continue;
    const options = Array.isArray(q.options)
      ? q.options
          .filter((opt) => opt && typeof opt.label === 'string' && opt.label.trim())
          .map((opt) => ({
            label: opt.label.trim(),
            description:
              typeof opt.description === 'string' && opt.description.trim()
                ? opt.description.trim()
                : '',
          }))
      : [];
    normalized.push({
      question: q.question.trim(),
      header: typeof q.header === 'string' && q.header.trim() ? q.header.trim() : '',
      multiSelect: Boolean(q.multiSelect),
      options,
    });
  }
  return normalized;
}

function buildActionId(promptId, qIdx, action) {
  return `${ACTION_PREFIX}:${promptId}:${qIdx}:${action}`;
}

export function parseAskUserActionId(actionId) {
  if (typeof actionId !== 'string') return null;
  const match = /^auq:([^:]+):(\d+):(\d+|done)$/.exec(actionId.trim());
  if (!match) return null;
  const promptId = match[1];
  const qIdx = Number(match[2]);
  const action = match[3] === 'done' ? 'done' : Number(match[3]);
  if (!Number.isInteger(qIdx) || qIdx < 0) return null;
  if (action !== 'done' && (!Number.isInteger(action) || action < 0)) return null;
  return { promptId, qIdx, action };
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
  if (includeFooterUrl) {
    lines.push('', includeFooterUrl);
  }
  return lines.join('\n');
}

function buildQuestionBlocks(promptId, qIdx, question, state, text) {
  const blocks = [{ type: 'section', text: { type: 'mrkdwn', text } }];
  if (!question.options.length) return blocks;
  const elements = question.options.map((opt, optIdx) => {
    const label = question.multiSelect
      ? `${state.selected.has(optIdx) ? '☑️' : '☐'} ${opt.label}`
      : opt.label;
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
  // Slack actions blocks hold at most 25 elements.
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

  prunePendingPrompts();
  const promptId = toolCallRowId != null ? String(toolCallRowId) : `p${nextFallbackPromptId++}`;

  const states = normalized.map((q) => ({
    selected: q.multiSelect ? new Set() : null,
    confirmed: q.options.length === 0,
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

  if (question.multiSelect && choice !== 'done') {
    const option = question.options[choice];
    if (!option) {
      await ephemeral('Invalid option.');
      return { action: 'ignored', reason: 'invalid_option_index' };
    }
    if (state.selected.has(choice)) {
      state.selected.delete(choice);
    } else {
      state.selected.add(choice);
    }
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

  let selectedText = '';
  if (question.multiSelect && choice === 'done') {
    if (state.selected.size === 0) {
      await ephemeral('Please select at least one option.');
      return { action: 'ask_user_incomplete', session_id: entry.sessionId, question_index: qIdx };
    }
    const labels = [...state.selected]
      .sort((a, b) => a - b)
      .map((idx) => question.options[idx]?.label)
      .filter(Boolean);
    selectedText = labels.join(', ');
    state.confirmed = true;
  } else {
    const option = question.options[choice];
    if (!option) {
      await ephemeral('Invalid option.');
      return { action: 'ignored', reason: 'invalid_option_index' };
    }
    state.selected = choice;
    state.confirmed = true;
    selectedText = option.label;
  }

  if (channel && messageTs && slackApp.bot_token) {
    await updateAnsweredMessage(slackApp.bot_token, {
      channel,
      ts: messageTs,
      state,
      selectedText,
    });
  }

  const allConfirmed = entry.states.every((s) => s.confirmed);
  if (!allConfirmed) {
    return { action: 'ask_user_partial', session_id: entry.sessionId, question_index: qIdx };
  }

  entry.answered = true;
  const answers = entry.questions.map((q2, idx) => {
    const s = entry.states[idx];
    let value = '';
    if (q2.options.length === 0) {
      value = '(replied in chat)';
    } else if (q2.multiSelect) {
      value = [...s.selected]
        .sort((a, b) => a - b)
        .map((optIdx) => q2.options[optIdx]?.label)
        .filter(Boolean)
        .join(', ');
    } else {
      value = q2.options[s.selected]?.label ?? '';
    }
    return { question: q2.question, value };
  });

  const content = answers
    .map((ans, idx) => `${entry.questions[idx].header || ans.question}: ${ans.value}`)
    .join('\n');

  const owner = session ? await app.service('users').get(session.user_id, {}) : null;
  await app.service('sessions').createDefaultBuilderMessage(
    {
      id: entry.sessionId,
      agent_id: entry.agentId,
      content,
      subtype: 'ask_user_answer',
      answers,
    },
    { user: owner }
  );

  return {
    action: 'ask_user_answered',
    session_id: entry.sessionId,
    answers,
  };
}
