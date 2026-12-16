/**
 * Interactive Telegram inline-keyboard support for `AskUserQuestions`.
 *
 * Renders each question's options as Telegram `InlineKeyboardMarkup` buttons
 * and resolves `callback_query` clicks into `ask_user_answer` session messages.
 */
import logger from '../logger.js';
import {
  applyAskUserChoice,
  dispatchAskUserAnswer,
  initAskUserQuestionState,
  normalizeAskUserQuestions,
  parseAskUserChoice,
} from './messaging/ask-user-state.js';
import { createPendingPromptStore } from './messaging/pending-prompt-store.js';
import { answerCallbackQuery, editMessageReplyMarkup, sendMessage } from './telegram.js';
import { updateResolvedApprovalMessage } from './telegram-approval-factory.js';

export { normalizeAskUserQuestions };

const CALLBACK_PREFIX = 'auq';
const pendingPrompts = createPendingPromptStore({ idPrefix: 'p' });

export function resetTelegramAskUserStateForTests() {
  pendingPrompts.reset();
}

function buildCallbackData(promptId, qIdx, action) {
  return `${CALLBACK_PREFIX}:${promptId}:${qIdx}:${action}`;
}

export function parseAskUserCallbackData(data) {
  return parseAskUserChoice(data);
}

function buildQuestionKeyboard(promptId, qIdx, question, state) {
  if (!question.options.length) return undefined;
  const rows = question.options.map((opt, optIdx) => {
    let label = opt.label;
    if (question.multiSelect) {
      const mark = state.selected.has(optIdx) ? '☑️' : '☐';
      label = `${mark} ${opt.label}`;
    }
    return [{ text: label.slice(0, 64), callback_data: buildCallbackData(promptId, qIdx, optIdx) }];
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
  if (question.header && question.header !== question.question) lines.push(`[${question.header}]`);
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
  if (includeFooterUrl) lines.push('', includeFooterUrl);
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

  const promptId = pendingPrompts.allocateId(toolCallRowId);
  const states = normalized.map((q) => ({
    ...initAskUserQuestionState(q),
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
    const sent = await sendMessage(target.token, {
      chatId: target.chatId,
      text,
      messageThreadId: target.messageThreadId,
      replyMarkup: buildQuestionKeyboard(promptId, qIdx, q, state),
      baseUrl: target.baseUrl,
    });
    state.baseText = text;
    state.messageId = sent?.message_id ?? null;
  }
  return true;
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

  const outcome = applyAskUserChoice(question, state, action);
  if (outcome.type === 'invalid_option') {
    await answerCb('Invalid option.');
    return { action: 'ignored', reason: 'invalid_option_index' };
  }
  if (outcome.type === 'incomplete') {
    await answerCb('Please select at least one option.', true);
    return { action: 'ask_user_incomplete', session_id: entry.sessionId, question_index: qIdx };
  }
  if (outcome.type === 'toggled') {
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
    const verb = outcome.selectedNow ? 'Selected' : 'Removed';
    await answerCb(`${verb}: ${outcome.label}`);
    return { action: 'ask_user_toggled', session_id: entry.sessionId, question_index: qIdx };
  }

  await answerCb(question.multiSelect ? 'Confirmed' : `Selected: ${outcome.selectedText}`);
  if (chatId != null && messageId != null) {
    await updateResolvedApprovalMessage(integration.token, {
      chatId,
      messageId,
      baseText: state.baseText,
      statusLine: `✓ Selected: ${outcome.selectedText}`,
      baseUrl,
    });
  }

  if (!entry.states.every((s) => s.confirmed)) {
    return { action: 'ask_user_partial', session_id: entry.sessionId, question_index: qIdx };
  }

  const answers = await dispatchAskUserAnswer(app, entry, owner);
  return { action: 'ask_user_answered', session_id: entry.sessionId, answers };
}
