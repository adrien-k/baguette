import { CARRIED_ASSISTANT_PROMPT_HEADING } from './context-cleared.js';

export const MOCK_AGENT_SUMMARY_TEXT =
  'Simulated turn complete — exercised file, shell, todo, task, MCP, and generic tools.';

export const MOCK_E2E_FULL_TURN_PROMPT = 'Exercise the mock agent for e2e';

export const MOCK_AGENT_COMMANDS_HEADING =
  '**Custom prompts** (send as your user message to exercise mock flows):';

/** List of special prompts supported by the mock agent (default response). */
export function mockAgentCommandsMessage() {
  return `${MOCK_AGENT_COMMANDS_HEADING}

- \`${MOCK_E2E_FULL_TURN_PROMPT}\` — full tool tour (file, shell, todo, task, MCP, subagent, and generic tools)
- \`${MOCK_E2E_QUICK_TURN_PROMPT}\` — short turn (no tool tour)
- \`${MOCK_E2E_SLOW_TURN_PROMPT}\` — slow turn that stays running briefly (for in-flight UI tests)
- \`${MOCK_E2E_LOOP_CONTEXT_PROMPT}\` — repeat the initial message (single-session loop context)
- \`${MOCK_E2E_SUBAGENT_PROMPT}\` — StartSubagent via MCP
- \`${MOCK_E2E_SUBAGENT_NOTIFY_PROMPT}\` — StartSubagent with \`notify_parent: true\`
- \`${MOCK_E2E_GLOBAL_CREATE_SUBAGENT_SESSION_PROMPT}\` — Global CreateSession spawning a notified subagent
- \`${MOCK_E2E_GLOBAL_FOLLOWUP_SUBAGENT_PROMPT}\` — Global follow-up to child session → subagent
- \`${MOCK_E2E_CREATE_PLAN_PROMPT}\` — CreatePlan UI; then **Run the plan** or reply \`Proceed with the plan.\`
- \`${MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT}\` — CreatePlan with \`interactive: false\`; turn continues (no Run/Refine)
- \`${MOCK_E2E_ASK_QUESTION_PROMPT}\` — AskUserQuestions UI; pick an option to submit answers
- \`${MOCK_E2E_GITPUSH_SESSION_PROMPT}\` — GitPush to the session branch (opens Push approval when auto-push is off)
- \`${MOCK_E2E_GITPUSH_PROMPT}\` — GitPush with \`branch: development\` (non-session target)
- \`${MOCK_E2E_GITPUSH_FORCE_PROMPT}\` — same with force: "force" (approval shows the --force warning)`;
}

/** Closing assistant text for the full tool-tour mock builder turn. */
export function mockAgentFullTurnClosingMessage() {
  return `${MOCK_AGENT_SUMMARY_TEXT}\n\n${mockAgentCommandsMessage()}`;
}

export const MOCK_REVIEWER_SUMMARY_TEXT =
  'Mock review complete — filed sample issues for UI and e2e coverage.';

/** Deterministic titles created by the mock reviewer turn (Issues tab). */
export const MOCK_REVIEW_ISSUES = [
  {
    severity: 'high',
    title: 'Mock review: missing error handling',
    description: 'Simulated finding from the mock reviewer agent.',
  },
  {
    severity: 'medium',
    title: 'Mock review: unclear naming',
    description: 'Second simulated issue for list and severity UI.',
  },
];

/** Shown in chat assertions and the mock model list. */
export const MOCK_STANDARD_MODEL_ID = 'mock-standard';
export const MOCK_SECONDARY_MODEL_ID = 'mock-secondary';
export const MOCK_CATALOG_ALT_API_KEY = 'mock-catalog-alt';
export const MOCK_ALT_PRIMARY_MODEL_ID = 'mock-alt-primary';

export const MOCK_E2E_CONFIG_A_LABEL = 'Mock E2E A';
export const MOCK_E2E_CONFIG_B_LABEL = 'Mock E2E B';
export const MOCK_E2E_SUBAGENT_PRESET_DESCRIPTION = 'e2e subagent preset';

/** E2e / dev: short mock turn (manual extra builders, subagent initial prompt). */
export const MOCK_E2E_QUICK_TURN_PROMPT = 'e2e quick mock turn';

/** E2e: turn that stays running briefly even when MOCK_AGENT_STEP_DELAY_MS=0. */
export const MOCK_E2E_SLOW_TURN_PROMPT = 'e2e slow mock turn';
export const MOCK_E2E_SLOW_TURN_SUMMARY = 'E2E slow mock turn complete.';

/**
 * E2e: single-session loop context. The reply is the text before this phrase
 * (the loop initial message) or, on later runs, the carried previous assistant
 * message in the model prompt.
 */
export const MOCK_E2E_LOOP_CONTEXT_PROMPT = 'e2e loop context';
export const MOCK_E2E_LOOP_CONTEXT_FALLBACK_REPLY = 'E2E loop context initial reply.';
export const MOCK_E2E_QUICK_TURN_SUMMARY = 'E2E quick mock turn complete.';

/** E2e: primary builder simulates MCP StartSubagent when user sends this phrase. */
export const MOCK_E2E_SUBAGENT_PROMPT = 'create a subagent for e2e tests';
export const MOCK_E2E_SUBAGENT_SUMMARY = 'E2E subagent started via MCP (StartSubagent).';
export const MOCK_E2E_SUBAGENT_NAME = 'E2E MCP subagent';

/** E2e: CreatePlan MCP + “Run the plan” follow-up. */
export const MOCK_E2E_CREATE_PLAN_PROMPT = 'e2e mock create a plan';
export const MOCK_E2E_PLAN_MARKDOWN = '# E2E mock plan\n\n1. First step\n2. Second step\n';
export const MOCK_E2E_PLAN_RUN_SUMMARY = 'E2E mock plan run complete.';

/** E2e: CreatePlan with interactive false + follow-on tools in the same turn. */
export const MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT = 'e2e mock create a non-interactive plan';
export const MOCK_E2E_PLAN_NON_INTERACTIVE_MARKDOWN =
  '# E2E mock orchestration plan\n\n1. Create todos\n2. Delegate via StartSubagent\n';
export const MOCK_E2E_PLAN_NON_INTERACTIVE_SUMMARY =
  'E2E non-interactive plan saved; turn continued.';

/** E2e: AskUserQuestions MCP + inline answer follow-up. */
export const MOCK_E2E_ASK_QUESTION_PROMPT = 'e2e mock ask me a question';
export const MOCK_E2E_ASK_QUESTION_TEXT = 'Which e2e path should we take?';
export const MOCK_E2E_ASK_ANSWER_SUMMARY = 'E2E mock question answer received.';

/**
 * E2e: real GitPush MCP tool call (needs a repo with an origin — see the
 * `gitpush-approval` e2e spec).
 */
/** Session-branch push (omit `branch` in the tool args). */
export const MOCK_E2E_GITPUSH_SESSION_PROMPT = 'e2e mock request a session-branch push approval';
export const MOCK_E2E_GITPUSH_SESSION_SUMMARY = 'E2E session-branch GitPush approval requested.';
/** Non-session target branch (`development` in the seeded bare origin). */
export const MOCK_E2E_GITPUSH_PROMPT = 'e2e mock request a push approval';
export const MOCK_E2E_GITPUSH_FORCE_PROMPT = 'e2e mock request a force push approval';
export const MOCK_E2E_GITPUSH_TARGET_BRANCH = 'development';
export const MOCK_E2E_GITPUSH_REASON = 'Fast-forward development with the committed e2e work.';
export const MOCK_E2E_GITPUSH_SUMMARY = 'E2E GitPush approval requested.';
export const MOCK_E2E_GITPUSH_OUTCOME_SUMMARY = 'E2E GitPush outcome acknowledged.';

/** E2e: real TelegramSendMessage MCP tool call from any session. */
export const MOCK_E2E_TELEGRAM_SEND_PROMPT = 'E2E telegram send message';
export const MOCK_E2E_TELEGRAM_OUTBOUND_TEXT = 'E2E outbound Telegram update from mock builder.';
export const MOCK_E2E_TELEGRAM_OUTBOUND_SUMMARY = 'E2E Telegram outbound message sent.';

/** E2e: Telegram-originated Global session exercising ListRepos, CreateSession restriction, and TelegramSendMessage. */
export const MOCK_E2E_TELEGRAM_INBOUND_MCP_PROMPT = 'E2E telegram inbound check';
export const MOCK_E2E_TELEGRAM_INBOUND_REPLY = 'E2E Telegram inbound MCP reply.';
export const MOCK_E2E_TELEGRAM_INBOUND_ASSISTANT_NOTE =
  'E2E Telegram inbound assistant summary (must not duplicate).';

/** E2e: global session -> CreateSession -> StartSubagent(notify_parent) -> follow-up propagation. */
export const MOCK_E2E_SUBAGENT_NOTIFY_PROMPT = 'e2e mock start notified subagent';
export const MOCK_E2E_SUBAGENT_NOTIFY_SUMMARY = 'E2E notified subagent started.';
export const MOCK_E2E_GLOBAL_CREATE_SUBAGENT_SESSION_PROMPT =
  'e2e mock global create subagent session';
export const MOCK_E2E_GLOBAL_CREATE_SESSION_SUMMARY =
  'E2E global CreateSession approval requested.';
export const MOCK_E2E_GLOBAL_FOLLOWUP_SUBAGENT_PROMPT = 'e2e mock global followup subagent';
export const MOCK_E2E_GLOBAL_FOLLOWUP_SENT_SUMMARY =
  'E2E global follow-up sent with notify_parent.';
export const MOCK_E2E_SUBAGENT_FOLLOWUP_PROMPT = 'e2e mock followup subagent';
export const MOCK_E2E_SUBAGENT_FOLLOWUP_DISPATCHED_SUMMARY =
  'E2E builder dispatched follow-up to subagent.';
export const MOCK_E2E_SUBAGENT_FOLLOWUP_TURN_PROMPT = 'e2e mock subagent followup turn';
export const MOCK_E2E_SUBAGENT_FOLLOWUP_TURN_SUMMARY = 'E2E subagent follow-up work complete.';
export const MOCK_E2E_SUBAGENT_WAKEUP_SUMMARY = 'E2E builder finished after subagent wake-up.';

/** E2e: ListSessionFiles + ReadSessionFile + SaveSessionFile round-trip. */
export const MOCK_E2E_SESSION_FILES_PROMPT = 'e2e mock process session files';
export const MOCK_E2E_SESSION_FILES_OUTPUT_NAME = 'processed-output.txt';
export const MOCK_E2E_SESSION_FILES_SUMMARY = 'E2E session files processed and saved for download.';

/**
 * @param {object | null | undefined} parsed - normalized user payload (`normalizeUserPayloadForStorage`)
 */
export function mockUserPromptText(parsed) {
  if (!parsed || parsed.type !== 'user') return '';
  if (typeof parsed.content === 'string') return parsed.content.trim();
  if (Array.isArray(parsed.content)) {
    return parsed.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim();
  }
  const legacy = parsed.message?.content;
  if (typeof legacy === 'string') return legacy.trim();
  if (Array.isArray(legacy)) {
    return legacy
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim();
  }
  return '';
}

/**
 * Reply for the loop-context scenario. Later runs echo the carried assistant
 * section of the model prompt; the first run echoes the initial message that
 * precedes the pattern in the stored user text.
 * @param {string} modelPrompt driver prompt, including any hidden carry hint
 * @param {string} [storedPrompt] user message text used to pick the scenario
 */
export function mockLoopContextReply(modelPrompt, storedPrompt = modelPrompt) {
  const model = String(modelPrompt ?? '');
  const marker = `${CARRIED_ASSISTANT_PROMPT_HEADING}\n`;
  const markerAt = model.indexOf(marker);
  if (markerAt !== -1) {
    const echoed = model
      .slice(markerAt + marker.length)
      .split(/\n\s*\n/)[0]
      .trim();
    if (echoed) return echoed;
  }
  const stored = String(storedPrompt ?? '');
  const patternAt = stored.toLowerCase().indexOf(MOCK_E2E_LOOP_CONTEXT_PROMPT.toLowerCase());
  if (patternAt > 0) {
    const before = stored.slice(0, patternAt).trim();
    if (before) return before;
  }
  return MOCK_E2E_LOOP_CONTEXT_FALLBACK_REPLY;
}

/** @returns {'full' | 'quick' | 'slow' | 'loop-context' | 'subagent-e2e' | 'plan-create-non-interactive' | 'plan-create' | 'plan-run' | 'ask-question' | 'ask-answer' | 'gitpush-session-e2e' | 'gitpush-e2e' | 'gitpush-force-e2e' | 'gitpush-outcome' | 'create-session-outcome' | 'telegram-send-e2e' | 'telegram-inbound-mcp-e2e'} */
export function mockAgentScenarioForPrompt(promptText) {
  const text = (promptText ?? '').trim().toLowerCase();
  if (text.includes(MOCK_E2E_SUBAGENT_NOTIFY_PROMPT.toLowerCase())) return 'subagent-notify-e2e';
  if (text.includes(MOCK_E2E_GLOBAL_CREATE_SUBAGENT_SESSION_PROMPT.toLowerCase())) {
    return 'global-create-subagent-session-e2e';
  }
  if (text.includes(MOCK_E2E_GLOBAL_FOLLOWUP_SUBAGENT_PROMPT.toLowerCase())) {
    return 'global-followup-subagent-e2e';
  }
  if (text.includes(MOCK_E2E_SUBAGENT_FOLLOWUP_PROMPT.toLowerCase())) {
    return 'subagent-followup-e2e';
  }
  if (text.includes(MOCK_E2E_SUBAGENT_FOLLOWUP_TURN_PROMPT.toLowerCase())) {
    return 'subagent-followup-turn-e2e';
  }
  if (text.startsWith('subagent ') && text.includes('finished with status')) {
    return 'subagent-wakeup-e2e';
  }
  if (text.startsWith('session ') && text.includes('finished with status')) {
    return 'quick';
  }
  if (text.includes(MOCK_E2E_SUBAGENT_PROMPT.toLowerCase())) return 'subagent-e2e';
  if (text.includes(MOCK_E2E_LOOP_CONTEXT_PROMPT.toLowerCase())) return 'loop-context';
  if (text.includes(MOCK_E2E_QUICK_TURN_PROMPT.toLowerCase())) return 'quick';
  if (text.includes(MOCK_E2E_SLOW_TURN_PROMPT.toLowerCase())) return 'slow';
  if (text.includes(MOCK_E2E_CREATE_PLAN_NON_INTERACTIVE_PROMPT.toLowerCase())) {
    return 'plan-create-non-interactive';
  }
  if (text.includes(MOCK_E2E_CREATE_PLAN_PROMPT.toLowerCase())) return 'plan-create';
  if (text === 'proceed with the plan.' || /^proceed with plan #\d+\.$/.test(text)) {
    return 'plan-run';
  }
  if (text.includes(MOCK_E2E_ASK_QUESTION_PROMPT.toLowerCase())) return 'ask-question';
  if (text.includes(MOCK_E2E_ASK_QUESTION_TEXT.toLowerCase())) return 'ask-answer';
  if (text.includes('gitpush approval resolved.')) return 'gitpush-outcome';
  if (text.includes('createsession approval resolved.')) return 'create-session-outcome';
  if (text.includes(MOCK_E2E_GITPUSH_FORCE_PROMPT.toLowerCase())) return 'gitpush-force-e2e';
  if (text.includes(MOCK_E2E_GITPUSH_SESSION_PROMPT.toLowerCase())) return 'gitpush-session-e2e';
  if (text.includes(MOCK_E2E_GITPUSH_PROMPT.toLowerCase())) return 'gitpush-e2e';
  if (text.includes(MOCK_E2E_TELEGRAM_SEND_PROMPT.toLowerCase())) return 'telegram-send-e2e';
  if (text.includes(MOCK_E2E_TELEGRAM_INBOUND_MCP_PROMPT.toLowerCase())) {
    return 'telegram-inbound-mcp-e2e';
  }
  if (text.includes(MOCK_E2E_SESSION_FILES_PROMPT.toLowerCase())) {
    return 'session-files-e2e';
  }
  if (text.includes(MOCK_E2E_FULL_TURN_PROMPT.toLowerCase())) return 'full';
  return 'commands';
}

/** True when `ENABLE_MOCK_AGENT=true` (server Node, or client via Vite `VITE_ENABLE_MOCK_AGENT`). */
export function isMockAgentSdkEnabled() {
  if (typeof process !== 'undefined' && process.env.ENABLE_MOCK_AGENT === 'true') {
    return true;
  }
  return typeof import.meta !== 'undefined' && import.meta.env?.VITE_ENABLE_MOCK_AGENT === 'true';
}

function defaultMockCatalog() {
  return [
    {
      id: MOCK_STANDARD_MODEL_ID,
      display_name: 'Mock Standard',
      variants: [
        {
          display_name: 'Normal',
          is_default: true,
          params: [{ id: 'verbosity', value: 'normal' }],
        },
        {
          display_name: 'Verbose',
          is_default: false,
          params: [{ id: 'verbosity', value: 'verbose' }],
        },
      ],
    },
    {
      id: MOCK_SECONDARY_MODEL_ID,
      display_name: 'Mock Secondary',
      variants: [
        {
          display_name: 'Normal',
          is_default: true,
          params: [{ id: 'verbosity', value: 'normal' }],
        },
      ],
    },
  ];
}

function altMockCatalog() {
  return [
    {
      id: MOCK_ALT_PRIMARY_MODEL_ID,
      display_name: 'Mock Alt Primary',
      variants: [
        {
          display_name: 'Normal',
          is_default: true,
          params: [{ id: 'verbosity', value: 'normal' }],
        },
      ],
    },
  ];
}

/**
 * @param {string | null | undefined} catalogKey — mock agent_configs api_key (fake catalog id).
 */
export function listMockModels(catalogKey) {
  if (!isMockAgentSdkEnabled()) return [];
  const key = (catalogKey ?? '').trim();
  if (key === MOCK_CATALOG_ALT_API_KEY) return altMockCatalog();
  return defaultMockCatalog();
}
