/**
 * Shared AskUserQuestions normalization, multi-select transitions, and
 * `ask_user_answer` dispatch used by Telegram and Slack.
 */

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

export function parseAskUserChoice(data) {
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

export function initAskUserQuestionState(question) {
  return {
    selected: question.multiSelect ? new Set() : null,
    confirmed: question.options.length === 0,
  };
}

function selectedLabels(question, selected) {
  return [...selected]
    .sort((a, b) => a - b)
    .map((idx) => question.options[idx]?.label)
    .filter(Boolean);
}

/**
 * Toggle a multi-select option or confirm a question.
 * Mutates `state` for toggle and confirm transitions.
 */
export function applyAskUserChoice(question, state, action) {
  if (question.multiSelect && action !== 'done') {
    const option = question.options[action];
    if (!option) return { type: 'invalid_option' };
    let selectedNow = false;
    if (state.selected.has(action)) {
      state.selected.delete(action);
    } else {
      state.selected.add(action);
      selectedNow = true;
    }
    return { type: 'toggled', selectedNow, label: option.label };
  }

  if (question.multiSelect) {
    if (state.selected.size === 0) return { type: 'incomplete' };
    state.confirmed = true;
    return { type: 'confirmed', selectedText: selectedLabels(question, state.selected).join(', ') };
  }

  const option = question.options[action];
  if (!option) return { type: 'invalid_option' };
  state.selected = action;
  state.confirmed = true;
  return { type: 'confirmed', selectedText: option.label };
}

function buildAskUserAnswers(entry) {
  const answers = entry.questions.map((question, idx) => {
    const state = entry.states[idx];
    let value = '';
    if (question.options.length === 0) {
      value = '(replied in chat)';
    } else if (question.multiSelect) {
      value = selectedLabels(question, state.selected).join(', ');
    } else {
      value = question.options[state.selected]?.label ?? '';
    }
    return { question: question.question, value };
  });
  const content = answers
    .map((ans, idx) => `${entry.questions[idx].header || ans.question}: ${ans.value}`)
    .join('\n');
  return { answers, content };
}

export async function dispatchAskUserAnswer(app, entry, owner) {
  entry.answered = true;
  const { answers, content } = buildAskUserAnswers(entry);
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
  return answers;
}
