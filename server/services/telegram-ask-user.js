/**
 * Interactive Telegram inline-keyboard support for `AskUserQuestions`.
 *
 * Renders each question's options as Telegram `InlineKeyboardMarkup` buttons
 * and resolves `callback_query` clicks into `ask_user_answer` session messages.
 */
import logger from '../logger.js';
import {
  answerCallbackQuery,
  editMessageReplyMarkup,
  editMessageText,
  sendMessage,
} from './telegram.js';

const CALLBACK_PREFIX = 'auq';
const MAX_PENDING_PROMPTS = 500;
const PROMPT_TTL_MS = 24 * 60 * 60 * 1000;

let nextFallbackPromptId = 1;

/** @type {Map<string, object>} */
const pendingPrompts = new Map();

export function resetTelegramAskUserStateForTests() {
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

export function normalizeAskUserQuestions(questions) {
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

function buildCallbackData(promptId, qIdx, action) {
  return `${CALLBACK_PREFIX}:${promptId}:${qIdx}:${action}`;
}

export function parseAskUserCallbackData(data) {
  if (typeof data !== 'string') return null;
  const match = /^auq:([^:]+):(\d+):(\d+|done)$/.exec(data.trim());
  if (!match) return null;
  const promptId = match[1];
  const qIdx = Number(match[2]);
  const action = match[3] === 'done' ? 'done' : Number(match[3]);
  if (!Number.isInteger(qIdx) || qIdx < 0) return null;
  if (action !== 'done' && (!Number.isInteger(action) || action < 0)) return null;
  return { promptId, qIdx, action };
}

function buildQuestionKeyboard(promptId, qIdx, question, state) {
  if (!question.options.length) return undefined;
  const rows = question.options.map((opt, optIdx) => {
    const label = question.multiSelect
      ? `${state.selected.has(optIdx) ? '☑️' : '☐'} ${opt.label}`
      : opt.label;
    return [
      {
        text: label.slice(0, 64),
        callback_data: buildCallbackData(promptId, qIdx, optIdx),
      },
    ];
  });
  if (question.multiSelect) {
    const count = state.selected.size;
    rows.push([
      {
        text: count > 0 ? `✅ Done (${count} selected)` : '✅ Done',
        callback_data: buildCallbackData(promptId, qIdx, 'done'),
      },
    ]);
  }
  return { inline_keyboard: rows };
}

function formatQuestionText(question, { includeFooterUrl } = {}) {
  const lines = [];
  if (question.header && question.header !== question.question) {
    lines.push(`[${question.header}]`);
  }
  lines.push(question.question);
  if (question.multiSelect && question.options.length > 0) {
    lines.push('(Select all that apply, then tap Done)');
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

/**
 * Sends `AskUserQuestions` prompts to Telegram with inline keyboard buttons and
 * registers the prompt so `callback_query` responses can complete it.
 */
export async function sendAskUserQuestionsToTelegram(
  target,
  { sessionId, agentId, userId, toolCallRowId, questions, sessionUrl } = {}
) {
  const normalized = normalizeAskUserQuestions(questions);
  if (normalized.length === 0) return false;

  prunePendingPrompts();
  const promptId = toolCallRowId != null ? String(toolCallRowId) : `p${nextFallbackPromptId++}`;

  const states = normalized.map((q) => ({
    selected: q.multiSelect ? new Set() : null,
    confirmed: q.options.length === 0,
    messageId: null,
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
    const replyMarkup = buildQuestionKeyboard(promptId, qIdx, q, state);
    const sent = await sendMessage(target.token, {
      chatId: target.chatId,
      text,
      messageThreadId: target.messageThreadId,
      replyMarkup,
      baseUrl: target.baseUrl,
    });
    state.baseText = text;
    state.messageId = sent?.message_id ?? null;
  }

  return true;
}

async function updateAnsweredMessage(token, { chatId, messageId, state, selectedText, baseUrl }) {
  if (messageId == null) return;
  const updatedText = `${state.baseText}\n\n✓ Selected: ${selectedText}`;
  try {
    await editMessageText(token, {
      chatId,
      messageId,
      text: updatedText,
      replyMarkup: { inline_keyboard: [] },
      baseUrl,
    });
  } catch {
    await editMessageReplyMarkup(token, {
      chatId,
      messageId,
      replyMarkup: { inline_keyboard: [] },
      baseUrl,
    }).catch(() => {});
  }
}

/**
 * Handles a Telegram `callback_query` for an `AskUserQuestions` inline button.
 * Returns `null` if the callback data does not belong to `AskUserQuestions`.
 */
export async function handleAskUserCallbackQuery(app, integration, callbackQuery, owner, baseUrl) {
  const parsed = parseAskUserCallbackData(callbackQuery?.data);
  if (!parsed) return null;

  const { promptId, qIdx, action } = parsed;
  const entry = pendingPrompts.get(promptId);
  const callbackQueryId = callbackQuery.id;
  const msg = callbackQuery.message;
  const chatId = msg?.chat?.id != null ? String(msg.chat.id) : null;
  const messageId = msg?.message_id ?? null;

  const answerCb = (text, showAlert = false) =>
    answerCallbackQuery(integration.token, {
      callbackQueryId,
      text,
      showAlert,
      baseUrl,
    }).catch((err) => {
      logger.warn(
        { integrationId: integration.id, callbackQueryId, err: err?.message },
        'Failed to answer Telegram callback query'
      );
    });

  if (!entry || entry.answered) {
    await answerCb('This question has already been answered or expired.');
    return { action: 'ignored', reason: 'expired_callback' };
  }

  if (entry.userId != null && owner?.id !== entry.userId) {
    await answerCb('You are not authorized to answer this question.', true);
    return { action: 'ignored', reason: 'unauthorized_user' };
  }

  const question = entry.questions[qIdx];
  const state = entry.states[qIdx];
  if (!question || !state) {
    await answerCb('Invalid question option.');
    return { action: 'ignored', reason: 'invalid_question_index' };
  }

  if (state.confirmed) {
    await answerCb('This question has already been answered.');
    return { action: 'ignored', reason: 'already_confirmed' };
  }

  if (question.multiSelect && action !== 'done') {
    const option = question.options[action];
    if (!option) {
      await answerCb('Invalid option.');
      return { action: 'ignored', reason: 'invalid_option_index' };
    }
    if (state.selected.has(action)) {
      state.selected.delete(action);
    } else {
      state.selected.add(action);
    }
    if (chatId != null && messageId != null) {
      await editMessageReplyMarkup(integration.token, {
        chatId,
        messageId,
        replyMarkup: buildQuestionKeyboard(promptId, qIdx, question, state),
        baseUrl,
      }).catch((err) => {
        logger.warn(
          { integrationId: integration.id, sessionId: entry.sessionId, err: err?.message },
          'Failed to update Telegram multi-select inline keyboard'
        );
      });
    }
    await answerCb(
      state.selected.has(action) ? `Selected: ${option.label}` : `Removed: ${option.label}`
    );
    return { action: 'ask_user_toggled', session_id: entry.sessionId, question_index: qIdx };
  }

  let selectedText = '';
  if (question.multiSelect && action === 'done') {
    if (state.selected.size === 0) {
      await answerCb('Please select at least one option.', true);
      return { action: 'ask_user_incomplete', session_id: entry.sessionId, question_index: qIdx };
    }
    const labels = [...state.selected]
      .sort((a, b) => a - b)
      .map((idx) => question.options[idx]?.label)
      .filter(Boolean);
    selectedText = labels.join(', ');
    state.confirmed = true;
    await answerCb('Confirmed');
  } else {
    const option = question.options[action];
    if (!option) {
      await answerCb('Invalid option.');
      return { action: 'ignored', reason: 'invalid_option_index' };
    }
    state.selected = action;
    state.confirmed = true;
    selectedText = option.label;
    await answerCb(`Selected: ${option.label}`);
  }

  if (chatId != null && messageId != null) {
    await updateAnsweredMessage(integration.token, {
      chatId,
      messageId,
      state,
      selectedText,
      baseUrl,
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
