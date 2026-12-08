import { spawn } from 'node:child_process';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataDirRelativePath } from '../../config.js';
import { agentWorktreeCwd } from '../../services/subagent-worktree.js';
import {
  mockAgentFullTurnClosingMessage,
  MOCK_E2E_QUICK_TURN_PROMPT,
  MOCK_E2E_QUICK_TURN_SUMMARY,
  mockLoopContextReply,
  MOCK_E2E_SUBAGENT_NAME,
  MOCK_E2E_SUBAGENT_PRESET_DESCRIPTION,
  MOCK_E2E_SUBAGENT_SUMMARY,
  MOCK_E2E_ASK_ANSWER_SUMMARY,
  MOCK_E2E_ASK_QUESTION_TEXT,
  MOCK_E2E_GITPUSH_REASON,
  MOCK_E2E_GITPUSH_OUTCOME_SUMMARY,
  MOCK_E2E_GITPUSH_SESSION_SUMMARY,
  MOCK_E2E_GITPUSH_SUMMARY,
  MOCK_E2E_GITPUSH_TARGET_BRANCH,
  MOCK_E2E_PLAN_MARKDOWN,
  MOCK_E2E_PLAN_NON_INTERACTIVE_MARKDOWN,
  MOCK_E2E_PLAN_NON_INTERACTIVE_SUMMARY,
  MOCK_E2E_PLAN_RUN_SUMMARY,
  MOCK_E2E_TELEGRAM_INBOUND_REPLY,
  MOCK_E2E_TELEGRAM_OUTBOUND_SUMMARY,
  MOCK_E2E_TELEGRAM_OUTBOUND_TEXT,
  MOCK_E2E_SESSION_FILES_OUTPUT_NAME,
  MOCK_E2E_SESSION_FILES_SUMMARY,
  MOCK_REVIEW_ISSUES,
  MOCK_REVIEWER_SUMMARY_TEXT,
  mockAgentScenarioForPrompt,
} from '../../../shared/mock-agent-sdk.js';
import { createGitPushTool } from '../../services/mcp/tools/git-push.js';
import { createTelegramSendMessageTool } from '../../services/mcp/tools/telegram-send-message.js';
import { createListReposTool } from '../../services/mcp/tools/list-repos.js';
import { createCreateSessionTool } from '../../services/mcp/tools/create-session.js';
import {
  createListSessionFilesTool,
  createReadSessionFileTool,
  createSaveSessionFileTool,
} from '../../services/mcp/tools/session-files.js';
import { createSessionAgentContext } from '../../services/mcp/lib/session-agent-context.js';
import { createAccountContext } from '../../services/mcp/lib/account-context.js';
import { loadConfiguredTelegramIntegrations } from '../../services/mcp/lib/telegram.js';
import { baguetteMcpToolSucceeded } from '../../services/baguette-mcp-tool-result.js';
import {
  SUBAGENT_DEFAULT_PRESET,
  normalizeSubagentDefaultMode,
} from '../../../shared/subagent-default-mode.js';
import { resolveEffectiveSubagentDefaultSettings } from '../../services/agent-config-resolver.js';
import { MOCK_TURN_COST_USD } from './record-turn-usage.js';

function parseNonNegativeMs(raw, fallback) {
  if (raw != null && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return fallback;
}

function mockSleepMs() {
  const raw = process.env.MOCK_AGENT_SLEEP_MS ?? process.env.DUMMY_AGENT_SLEEP_MS;
  return parseNonNegativeMs(raw, 5000);
}

/** Pause between tool completions and before the assistant message (UI pacing). */
function mockStepDelayMs() {
  return parseNonNegativeMs(process.env.MOCK_AGENT_STEP_DELAY_MS, 600);
}

function delay(ms, abortSignal) {
  if (ms <= 0) return Promise.resolve();
  if (abortSignal?.aborted) return Promise.reject(new Error('Aborted'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true });
    timer.unref?.();
  });
}

function runShell(cwd, command, abortSignal) {
  if (abortSignal?.aborted) {
    return Promise.reject(new Error('Aborted'));
  }
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-lc', command], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    const onAbort = () => {
      child.kill('SIGTERM');
      reject(new Error('Aborted'));
    };
    if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      if (abortSignal) abortSignal.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      if (abortSignal) abortSignal.removeEventListener('abort', onAbort);
      if (abortSignal?.aborted) {
        reject(new Error('Aborted'));
        return;
      }
      resolve({ stdout, stderr, code: code ?? 1 });
    });
  });
}

/**
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockTool(writer, abortSignal, { callId, name, args, rawResult, isError, run }) {
  if (abortSignal?.aborted) throw new Error('Aborted');
  await writer.startTool(callId, name, args);
  let result = rawResult;
  let error = isError;
  if (run) {
    try {
      const out = await run();
      if (out != null && result === undefined) result = out;
    } catch (err) {
      if (err?.message === 'Aborted') throw err;
      error = true;
      result = { content: err?.message ?? 'Tool failed' };
    }
  }
  await writer.completeTool(callId, {
    name,
    args,
    rawResult: result,
    isError: error,
  });
  await delay(mockStepDelayMs(), abortSignal);
}

/** Persist a successful mock turn result, charging the fake per-turn cost. */
async function persistMockTurnResult(
  /** @type {import('../../shared/message-stream-writer.ts').MessageStreamWriter} */ writer
) {
  await writer.persistTurnResult({
    type: 'turn_result',
    status: 'ok',
    error_message: null,
    total_cost_usd: MOCK_TURN_COST_USD,
  });
}

/**
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockQuickTurn({ writer, abortSignal }) {
  await writer.appendThinking('E2E quick mock turn…');
  await delay(mockStepDelayMs(), abortSignal);
  await writer.appendAssistantText(MOCK_E2E_QUICK_TURN_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * One tool call so the chat has a Worked group, then the loop-context reply.
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockLoopContextTurn({ writer, abortSignal, modelPrompt, userPrompt }) {
  await runMockTool(writer, abortSignal, {
    callId: 'mock-e2e-loop-context',
    name: 'Bash',
    args: { command: 'echo e2e-loop-context' },
    rawResult: { stdout: 'e2e-loop-context\n', stderr: '', exit_code: 0 },
  });
  await writer.appendAssistantText(mockLoopContextReply(modelPrompt || userPrompt, userPrompt));
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

const MOCK_E2E_ASK_OPTIONS = [
  { label: 'Plan flow', description: 'Exercise CreatePlan UI' },
  { label: 'Ask flow', description: 'Exercise AskUserQuestions UI' },
];

/**
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockPlanCreateTurn({ writer, abortSignal }) {
  await runMockTool(writer, abortSignal, {
    callId: 'mock-e2e-create-plan',
    name: 'mcp__baguette__CreatePlan',
    args: { markdown: MOCK_E2E_PLAN_MARKDOWN, interactive: true },
    rawResult: JSON.stringify({ ok: true, markdown: MOCK_E2E_PLAN_MARKDOWN }),
  });
  await persistMockTurnResult(writer);
  return { awaitingUser: true };
}

/**
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockPlanCreateNonInteractiveTurn({ writer, abortSignal }) {
  await runMockTool(writer, abortSignal, {
    callId: 'mock-e2e-create-plan-non-interactive',
    name: 'mcp__baguette__CreatePlan',
    args: {
      markdown: MOCK_E2E_PLAN_NON_INTERACTIVE_MARKDOWN,
      interactive: false,
    },
    rawResult: JSON.stringify({
      ok: true,
      markdown: MOCK_E2E_PLAN_NON_INTERACTIVE_MARKDOWN,
    }),
  });
  await runMockTool(writer, abortSignal, {
    callId: 'mock-e2e-todo-after-non-interactive-plan',
    name: 'mcp__baguette__CreateTodo',
    args: {
      title: 'E2E orchestration step',
      content: 'Mock todo created in the same turn after a non-interactive plan.',
    },
    rawResult: JSON.stringify({
      ok: true,
      todo: { ref: 1, title: 'E2E orchestration step', status: 'pending' },
    }),
  });
  await writer.appendAssistantText(MOCK_E2E_PLAN_NON_INTERACTIVE_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockPlanRunTurn({ writer }) {
  // Run the plan is a user message only — do not call StartPlan here.
  await writer.appendAssistantText(MOCK_E2E_PLAN_RUN_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockAskQuestionTurn({ writer, abortSignal }) {
  const questions = [
    {
      question: MOCK_E2E_ASK_QUESTION_TEXT,
      options: MOCK_E2E_ASK_OPTIONS,
    },
  ];
  await runMockTool(writer, abortSignal, {
    callId: 'mock-e2e-ask-user',
    name: 'mcp__baguette__AskUserQuestions',
    args: { questions },
    rawResult: JSON.stringify({ ok: true, questions }),
  });
  await persistMockTurnResult(writer);
  return { awaitingUser: true };
}

/**
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockAskAnswerTurn({ writer }) {
  await writer.appendAssistantText(MOCK_E2E_ASK_ANSWER_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockGitPushOutcomeTurn({ writer }) {
  await writer.appendAssistantText(MOCK_E2E_GITPUSH_OUTCOME_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

async function runMockCreateSessionOutcomeTurn({ writer }) {
  await writer.appendAssistantText('Session approval noted.');
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * Real GitPush MCP tool call for e2e: commits a scratch file, then calls the
 * actual tool handler so the Push approval modal opens in the UI. Needs a
 * session whose repo has an origin (seeded by the e2e spec).
 */
async function runMockGitPushE2eTurn({
  session,
  app,
  writer,
  abortSignal,
  branch,
  source_branch: sourceBranch,
  force,
  summary = MOCK_E2E_GITPUSH_SUMMARY,
}) {
  const cwd = resolveDataDirRelativePath(session.session_path);
  if (!cwd) {
    throw new Error('Session worktree is not ready');
  }

  await writer.appendThinking('Committing e2e work, then requesting a push approval…');
  await delay(mockStepDelayMs(), abortSignal);

  const scratchRel = '.baguette-mock/gitpush-note.txt';
  await mkdir(join(cwd, '.baguette-mock'), { recursive: true });
  await writeFile(join(cwd, scratchRel), 'e2e gitpush work\n', 'utf8');
  await runShell(
    cwd,
    `git add ${scratchRel} && git -c user.name=E2E -c user.email=e2e@baguette.dev commit -m "e2e: gitpush work"`,
    abortSignal
  );

  const toolArgs = {
    ...(branch ? { branch } : {}),
    ...(sourceBranch ? { source_branch: sourceBranch } : {}),
    ...(force ? { force } : {}),
    reason: MOCK_E2E_GITPUSH_REASON,
  };
  const ctx = createSessionAgentContext(session, app);
  const tool = createGitPushTool(ctx);
  const rawResult = await tool.handler(toolArgs);
  await runMockTool(writer, abortSignal, {
    callId: 'mock-gitpush',
    name: 'mcp__baguette__GitPush',
    args: toolArgs,
    rawResult,
  });

  let approvalRequested = false;
  try {
    const text = rawResult?.content?.[0]?.text;
    if (typeof text === 'string') {
      const parsed = JSON.parse(text);
      approvalRequested = parsed?.approval_requested === true;
    }
  } catch {
    approvalRequested = false;
  }

  if (approvalRequested) {
    await persistMockTurnResult(writer);
    return { awaitingUser: true };
  }

  await writer.appendAssistantText(summary);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * Primary builder turn: real StartSubagent (MCP flag) for e2e session-agent coverage.
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockSubagentE2eTurn({ app, session, userId, writer, abortSignal, turnId }) {
  await writer.appendThinking('Calling StartSubagent for e2e…');
  await delay(mockStepDelayMs(), abortSignal);

  const callId =
    turnId != null ? `mock-mcp-start-subagent-${turnId}` : `mock-mcp-start-subagent-${Date.now()}`;
  const toolArgs = {
    name: MOCK_E2E_SUBAGENT_NAME,
    initial_prompt: MOCK_E2E_QUICK_TURN_PROMPT,
  };
  await writer.startTool(callId, 'mcp__baguette__StartSubagent', toolArgs);
  try {
    const db = app.get('db');
    const settings = await resolveEffectiveSubagentDefaultSettings(db, userId);
    const mode = normalizeSubagentDefaultMode(settings.mode);
    let preset_model_id;
    if (mode === SUBAGENT_DEFAULT_PRESET) {
      const preset = await db('agent_model_presets')
        .where({ user_id: userId })
        .where('description', 'like', `%${MOCK_E2E_SUBAGENT_PRESET_DESCRIPTION}%`)
        .orderBy('id', 'asc')
        .first();
      if (!preset) {
        throw new Error('No e2e subagent preset configured');
      }
      preset_model_id = preset.id;
    }
    const parentAgent = await db('agents').where({ session_id: session.id, is_primary: 1 }).first();
    const result = await app.service('agents').startSubagent(
      {
        session_id: session.id,
        name: MOCK_E2E_SUBAGENT_NAME,
        initial_prompt: MOCK_E2E_QUICK_TURN_PROMPT,
        wait_for_completion: false,
        ...(parentAgent?.id != null ? { parent_agent_id: parentAgent.id } : {}),
        ...(preset_model_id != null ? { preset_model_id } : {}),
      },
      { user: { id: userId }, provider: 'rest' }
    );
    await writer.completeTool(callId, {
      name: 'mcp__baguette__StartSubagent',
      args: toolArgs,
      rawResult: JSON.stringify({
        ok: true,
        agent_id: result.agent_id,
        ref: result.ref,
        status: result.status,
        session_id: result.session_id,
      }),
      isError: false,
    });
  } catch (err) {
    if (err?.message === 'Aborted') throw err;
    await writer.completeTool(callId, {
      name: 'mcp__baguette__StartSubagent',
      args: toolArgs,
      rawResult: { content: err?.message ?? 'StartSubagent failed' },
      isError: true,
    });
    throw err;
  }
  await delay(mockStepDelayMs(), abortSignal);

  await writer.appendAssistantText(MOCK_E2E_SUBAGENT_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

function unwrapMcpToolResultText(rawResult) {
  const text = rawResult?.content?.[0]?.text;
  return typeof text === 'string' ? text : rawResult;
}

/**
 * E2e: invokes the real TelegramSendMessage MCP tool from any session.
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockTelegramSendE2eTurn({ app, session, agent, writer, abortSignal, turnId }) {
  if (!app || !session) {
    throw new Error('telegram-send-e2e mock turn requires app and session');
  }
  await writer.appendThinking('Sending outbound message via TelegramSendMessage MCP tool…');
  await delay(mockStepDelayMs(), abortSignal);

  const telegramIntegrations = await loadConfiguredTelegramIntegrations(app, session.user_id);
  const ctx = createSessionAgentContext(session, app, {
    telegramIntegrations,
    callerAgent: agent,
  });
  const tool = createTelegramSendMessageTool(ctx);
  const toolArgs = { text: MOCK_E2E_TELEGRAM_OUTBOUND_TEXT };
  const rawResult = await tool.handler(toolArgs);
  const callSuffix = turnId != null ? String(turnId) : String(Date.now());

  await runMockTool(writer, abortSignal, {
    callId: `mock-telegram-send-${callSuffix}`,
    name: 'mcp__baguette__TelegramSendMessage',
    args: toolArgs,
    rawResult: unwrapMcpToolResultText(rawResult),
    isError: !baguetteMcpToolSucceeded(rawResult),
  });

  await writer.appendAssistantText(MOCK_E2E_TELEGRAM_OUTBOUND_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

async function runMockSessionFilesE2eTurn({ app, session, agent, writer, abortSignal, turnId }) {
  if (!app || !session) {
    throw new Error('session-files-e2e mock turn requires app and session');
  }
  await writer.appendThinking('Inspecting uploaded session files and saving output…');
  await delay(mockStepDelayMs(), abortSignal);

  const ctx = createSessionAgentContext(session, app, { callerAgent: agent });
  const callSuffix = turnId != null ? String(turnId) : String(Date.now());

  const listTool = createListSessionFilesTool(ctx);
  const listArgs = { source: 'user' };
  const listRaw = await listTool.handler(listArgs);
  const listText = unwrapMcpToolResultText(listRaw);
  await runMockTool(writer, abortSignal, {
    callId: `mock-list-session-files-${callSuffix}`,
    name: 'mcp__baguette__ListSessionFiles',
    args: listArgs,
    rawResult: listText,
    isError: !baguetteMcpToolSucceeded(listRaw),
  });

  let uploadedContent = 'no uploaded files found';
  let sourceName = 'none';
  try {
    const parsedList = JSON.parse(listText);
    const firstFile = parsedList?.files?.[0];
    if (firstFile?.id != null) {
      sourceName = firstFile.filename;
      const readTool = createReadSessionFileTool(ctx);
      const readArgs = { file_id: firstFile.id };
      const readRaw = await readTool.handler(readArgs);
      const readText = unwrapMcpToolResultText(readRaw);
      await runMockTool(writer, abortSignal, {
        callId: `mock-read-session-file-${callSuffix}`,
        name: 'mcp__baguette__ReadSessionFile',
        args: readArgs,
        rawResult: readText,
        isError: !baguetteMcpToolSucceeded(readRaw),
      });
      const parsedRead = JSON.parse(readText);
      if (typeof parsedRead?.content === 'string') {
        uploadedContent = parsedRead.content;
      }
    }
  } catch {
    /* keep fallback content */
  }

  const saveTool = createSaveSessionFileTool(ctx);
  const saveArgs = {
    filename: MOCK_E2E_SESSION_FILES_OUTPUT_NAME,
    content: `Processed (${sourceName}):\n${uploadedContent}`,
    description: `Processed output from ${sourceName}`,
  };
  const saveRaw = await saveTool.handler(saveArgs);
  await runMockTool(writer, abortSignal, {
    callId: `mock-save-session-file-${callSuffix}`,
    name: 'mcp__baguette__SaveSessionFile',
    args: saveArgs,
    rawResult: unwrapMcpToolResultText(saveRaw),
    isError: !baguetteMcpToolSucceeded(saveRaw),
  });

  await writer.appendAssistantText(MOCK_E2E_SESSION_FILES_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * E2e: runs inside a Telegram-originated Global session, exercising real ListRepos,
 * CreateSession repo restriction enforcement, and TelegramSendMessage (which must
 * suppress turn-end fallback duplication of the subsequent assistant summary).
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockTelegramInboundMcpE2eTurn({
  app,
  session,
  agent,
  userPrompt,
  writer,
  abortSignal,
  turnId,
}) {
  if (!app || !session) {
    throw new Error('telegram-inbound-mcp-e2e mock turn requires app and session');
  }
  await writer.appendThinking('Running Telegram inbound MCP verification…');
  await delay(mockStepDelayMs(), abortSignal);

  const callSuffix = turnId != null ? String(turnId) : String(Date.now());
  const user = await app.service('users').get(session.user_id, {});
  const accountCtx = createAccountContext(user, app, {
    callerSession: session,
    callerAgent: agent,
  });

  const listReposTool = createListReposTool(accountCtx);
  const listReposResult = await listReposTool.handler({});
  await runMockTool(writer, abortSignal, {
    callId: `mock-telegram-list-repos-${callSuffix}`,
    name: 'mcp__baguette__ListRepos',
    args: {},
    rawResult: unwrapMcpToolResultText(listReposResult),
    isError: !baguetteMcpToolSucceeded(listReposResult),
  });

  const blockedMatch = /blocked_repo_id=(\d+)/i.exec(userPrompt || '');
  if (blockedMatch) {
    const blockedRepoId = Number(blockedMatch[1]);
    const createSessionTool = createCreateSessionTool(accountCtx);
    const createArgs = {
      repo_id: blockedRepoId,
      base_branch: 'master',
      initial_prompt: 'E2E blocked repo attempt',
    };
    const createResult = await createSessionTool.handler(createArgs);
    await runMockTool(writer, abortSignal, {
      callId: `mock-telegram-create-session-${callSuffix}`,
      name: 'mcp__baguette__CreateSession',
      args: createArgs,
      rawResult: unwrapMcpToolResultText(createResult),
      isError: !baguetteMcpToolSucceeded(createResult),
    });
  }

  await writer.appendAssistantText(MOCK_E2E_TELEGRAM_INBOUND_REPLY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * Deterministic dev-only turn exercising every agent tool kind in chat.
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 * @returns {Promise<{ awaitingUser?: boolean }>}
 */
export async function runMockAgentTurn({
  session,
  writer,
  abortSignal,
  userPrompt = '',
  modelPrompt = '',
  app,
  userId,
  turnId = null,
  agent = null,
}) {
  const scenario = mockAgentScenarioForPrompt(userPrompt);
  if (scenario === 'quick') {
    return runMockQuickTurn({ writer, abortSignal });
  }
  if (scenario === 'loop-context') {
    return runMockLoopContextTurn({ writer, abortSignal, modelPrompt, userPrompt });
  }
  if (scenario === 'subagent-e2e') {
    if (!app || userId == null) {
      throw new Error('subagent-e2e mock turn requires app and userId');
    }
    return runMockSubagentE2eTurn({ app, session, userId, writer, abortSignal, turnId });
  }
  if (scenario === 'plan-create') {
    return runMockPlanCreateTurn({ writer, abortSignal });
  }
  if (scenario === 'plan-create-non-interactive') {
    return runMockPlanCreateNonInteractiveTurn({ writer, abortSignal });
  }
  if (scenario === 'plan-run') {
    return runMockPlanRunTurn({ writer, abortSignal });
  }
  if (scenario === 'ask-question') {
    return runMockAskQuestionTurn({ writer, abortSignal });
  }
  if (scenario === 'ask-answer') {
    return runMockAskAnswerTurn({ writer, abortSignal });
  }
  if (scenario === 'gitpush-outcome') {
    return runMockGitPushOutcomeTurn({ writer });
  }
  if (scenario === 'create-session-outcome') {
    return runMockCreateSessionOutcomeTurn({ writer });
  }
  if (scenario === 'gitpush-session-e2e') {
    return runMockGitPushE2eTurn({
      session,
      app,
      writer,
      abortSignal,
      summary: MOCK_E2E_GITPUSH_SESSION_SUMMARY,
    });
  }
  if (scenario === 'gitpush-e2e') {
    return runMockGitPushE2eTurn({
      session,
      app,
      writer,
      abortSignal,
      branch: MOCK_E2E_GITPUSH_TARGET_BRANCH,
    });
  }
  if (scenario === 'gitpush-force-e2e') {
    return runMockGitPushE2eTurn({
      session,
      app,
      writer,
      abortSignal,
      branch: MOCK_E2E_GITPUSH_TARGET_BRANCH,
      force: 'force',
    });
  }
  if (scenario === 'telegram-send-e2e') {
    return runMockTelegramSendE2eTurn({
      app,
      session,
      agent,
      writer,
      abortSignal,
      turnId,
    });
  }
  if (scenario === 'telegram-inbound-mcp-e2e') {
    return runMockTelegramInboundMcpE2eTurn({
      app,
      session,
      agent,
      userPrompt,
      writer,
      abortSignal,
      turnId,
    });
  }
  if (scenario === 'session-files-e2e') {
    return runMockSessionFilesE2eTurn({
      app,
      session,
      agent,
      writer,
      abortSignal,
      turnId,
    });
  }

  const cwd = agentWorktreeCwd(session, agent);
  if (!cwd) {
    throw new Error('Session worktree is not ready');
  }

  const mockDir = join(cwd, '.baguette-mock');
  const notesRel = '.baguette-mock/notes.txt';
  const scratchRel = '.baguette-mock/scratch.txt';
  await mkdir(mockDir, { recursive: true });

  const notesInitial = '# Mock agent notes\n\nFirst file from the simulated turn.\n';
  const notesEdited =
    '# Mock agent notes\n\nFirst file from the simulated turn.\n\nEdited in a second step.\n';

  await writer.appendThinking('Simulating a full tool tour for UI and e2e coverage…');
  await writer.flushAssistant();

  await runMockTool(writer, abortSignal, {
    callId: 'mock-todo',
    name: 'TodoWrite',
    args: {
      todos: [
        { content: 'Exercise every tool kind', status: 'completed' },
        { content: 'Finish with assistant summary', status: 'in_progress' },
      ],
    },
    rawResult: { status: 'ok' },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-write-notes',
    name: 'Write',
    args: { file_path: notesRel, content: notesInitial },
    rawResult: { status: 'ok' },
    run: async () => {
      await writeFile(join(cwd, notesRel), notesInitial, 'utf8');
    },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-read-notes',
    name: 'Read',
    args: { file_path: notesRel },
    rawResult: { content: notesInitial },
    run: async () => {
      await readFile(join(cwd, notesRel), 'utf8');
    },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-edit-notes',
    name: 'Edit',
    args: {
      file_path: notesRel,
      old_string: 'First file from the simulated turn.',
      new_string: 'First file from the simulated turn.\n\nEdited in a second step.',
    },
    rawResult: {
      diff: '@@ mock @@\n+Edited in a second step.\n',
    },
    run: async () => {
      await writeFile(join(cwd, notesRel), notesEdited, 'utf8');
    },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-glob',
    name: 'Glob',
    args: { pattern: '**/*.txt', path: '.baguette-mock' },
    rawResult: { matches: [notesRel] },
    run: async () => {
      await runShell(cwd, 'ls -1 .baguette-mock/*.txt 2>/dev/null || true', abortSignal);
    },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-grep',
    name: 'Grep',
    args: { pattern: 'Mock agent', path: notesRel },
    rawResult: { content: `${notesRel}:1:# Mock agent notes` },
    run: async () => {
      await runShell(cwd, `grep -n "Mock agent" "${notesRel}" || true`, abortSignal);
    },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-write-scratch',
    name: 'Write',
    args: { file_path: scratchRel, content: 'temporary\n' },
    rawResult: { status: 'ok' },
    run: async () => {
      await writeFile(join(cwd, scratchRel), 'temporary\n', 'utf8');
    },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-delete-scratch',
    name: 'Delete',
    args: { file_path: scratchRel },
    rawResult: { status: 'ok' },
    run: async () => {
      await unlink(join(cwd, scratchRel)).catch(() => {});
    },
  });

  const sleepSec = mockSleepMs() / 1000;
  const bashCommand = sleepSec > 0 ? `sleep ${sleepSec}` : 'echo mock bash';
  await runMockTool(writer, abortSignal, {
    callId: 'mock-bash',
    name: 'Bash',
    args: { command: bashCommand },
    run: async () => {
      const { stdout, stderr, code } = await runShell(cwd, bashCommand, abortSignal);
      return { exit_code: code, stdout, stderr };
    },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-task',
    name: 'Task',
    args: {
      description: 'Quick explore pass',
      subagent_type: 'explore',
    },
    rawResult: { summary: 'Mock subagent: scanned `.baguette-mock/` (no issues).' },
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-mcp-config-repo',
    name: 'mcp__baguette__ConfigRepoPrompt',
    args: {},
    rawResult: JSON.stringify({
      ok: true,
      prompt: 'Mock config repo prompt snippet',
    }),
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-generic',
    name: 'WebFetch',
    args: {
      url: 'https://example.com/mock',
      description: 'Unhandled tool name maps to generic',
    },
    rawResult: '<html>mock fetch</html>',
  });

  await runMockTool(writer, abortSignal, {
    callId: 'mock-todo-complete',
    name: 'TodoWrite',
    args: {
      todos: [
        { content: 'Exercise every tool kind', status: 'completed' },
        { content: 'Finish with assistant summary', status: 'completed' },
      ],
    },
    rawResult: { status: 'ok' },
  });

  await delay(mockStepDelayMs(), abortSignal);
  await writer.appendAssistantText(mockAgentFullTurnClosingMessage());
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

/**
 * Deterministic dev-only reviewer turn: CreateIssue-style MCP tools + summary.
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 * @param {(spec: { severity: string, title: string, description: string }) => Promise<unknown>} createIssue
 */
export async function runMockReviewerTurn({ writer, abortSignal, createIssue }) {
  await writer.appendThinking('Simulating reviewer findings for the Issues tab…');
  await writer.flushAssistant();
  await delay(mockStepDelayMs(), abortSignal);

  let ref = 0;
  for (const spec of MOCK_REVIEW_ISSUES) {
    ref += 1;
    await runMockTool(writer, abortSignal, {
      callId: `mock-create-issue-${ref}`,
      name: 'mcp__baguette__CreateIssue',
      args: {
        severity: spec.severity,
        title: spec.title,
        description: spec.description,
      },
      run: async () => {
        const issue = await createIssue(spec);
        return JSON.stringify({ ok: true, issue });
      },
    });
  }

  await delay(mockStepDelayMs(), abortSignal);
  await writer.appendAssistantText(MOCK_REVIEWER_SUMMARY_TEXT);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
}
