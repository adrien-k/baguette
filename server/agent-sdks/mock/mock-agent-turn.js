import { spawn } from 'node:child_process';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataDirRelativePath } from '../../config.js';
import { agentWorktreeCwd } from '../../services/subagent-worktree.js';
import {
  mockAgentCommandsMessage,
  mockAgentFullTurnClosingMessage,
  MOCK_E2E_QUICK_TURN_PROMPT,
  MOCK_E2E_QUICK_TURN_SUMMARY,
  MOCK_E2E_SLOW_TURN_SUMMARY,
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
  MOCK_E2E_SUBAGENT_NOTIFY_PROMPT,
  MOCK_E2E_SUBAGENT_NOTIFY_SUMMARY,
  MOCK_E2E_GLOBAL_CREATE_SESSION_SUMMARY,
  MOCK_E2E_GLOBAL_FOLLOWUP_SENT_SUMMARY,
  MOCK_E2E_SUBAGENT_FOLLOWUP_PROMPT,
  MOCK_E2E_SUBAGENT_FOLLOWUP_DISPATCHED_SUMMARY,
  MOCK_E2E_SUBAGENT_FOLLOWUP_TURN_PROMPT,
  MOCK_E2E_SUBAGENT_FOLLOWUP_TURN_SUMMARY,
  MOCK_E2E_SUBAGENT_WAKEUP_SUMMARY,
  MOCK_E2E_SESSION_FILES_OUTPUT_NAME,
  MOCK_E2E_SESSION_FILES_SUMMARY,
  MOCK_REVIEW_ISSUES,
  MOCK_REVIEWER_SUMMARY_TEXT,
  mockAgentScenarioForPrompt,
} from '../../../shared/mock-agent-sdk.js';
import { createGitPushTool } from '../../services/mcp/tools/git-push.js';
import { createSlackPostMessageTool } from '../../services/mcp/tools/slack-post-message.js';
import { loadConfiguredSlackApps } from '../../services/mcp/lib/slack.js';
import { postMessage as slackPostMessage } from '../../services/slack/slack.js';
import { createTelegramSendMessageTool } from '../../services/mcp/tools/telegram-send-message.js';
import { createListReposTool } from '../../services/mcp/tools/list-repos.js';
import { createCreateSessionTool } from '../../services/mcp/tools/create-session.js';
import { createSearchSessionsTool } from '../../services/mcp/tools/search-sessions.js';
import { createCreateAgentMessageTool } from '../../services/mcp/tools/create-agent-message.js';
import {
  createListSessionFilesTool,
  createReadSessionFileTool,
  createSaveSessionFileTool,
} from '../../services/mcp/tools/session-files.js';
import { createSessionAgentContext } from '../../services/mcp/lib/session-agent-context.js';
import { createAccountContext } from '../../services/mcp/lib/account-context.js';
import {
  loadConfiguredTelegramIntegrations,
  parseIntegrationContext,
} from '../../services/mcp/lib/telegram.js';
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
  return parseNonNegativeMs(raw, 2500);
}

/** Pause between tool completions and before the assistant message (UI pacing). */
function mockStepDelayMs() {
  return parseNonNegativeMs(process.env.MOCK_AGENT_STEP_DELAY_MS, 300);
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
async function runMockQuickTurn({ session, app, agent, writer, abortSignal, turnId }) {
  await writer.appendThinking('E2E quick mock turn…');
  await delay(mockStepDelayMs(), abortSignal);
  // Slack global sessions only post replies via SlackPostMessage (the bot does not echo
  // assistant text). Call it here so e2e tagged-thread tests see the mock summary.
  if (app && session?.id) {
    const db = app.get('db');
    let posted = false;
    let toolArgs = { text: MOCK_E2E_QUICK_TURN_SUMMARY };
    let rawResult = null;
    for (let attempt = 0; attempt < 20 && !posted; attempt += 1) {
      const freshSession = (await db('sessions').where({ id: session.id }).first()) ?? session;
      // Slack thread sessions persist `integration_id` on create. Repo sessions and
      // globals without an integration never grow one — waiting only adds 2s per turn.
      if (!freshSession.integration_id) break;
      const integration = await db('integrations')
        .where({ id: freshSession.integration_id })
        .first();
      if (integration?.type !== 'slack') break;
      const slackApps = await loadConfiguredSlackApps(app);
      let slackApp =
        slackApps.find((row) => Number(row.id) === Number(freshSession.integration_id)) ??
        slackApps[0];
      if (!slackApp?.bot_token && freshSession.integration_id) {
        try {
          slackApp = await app.service('admin/slack').get(freshSession.integration_id, {});
        } catch {
          slackApp = slackApp ?? null;
        }
      }
      const slackContext = parseIntegrationContext(freshSession.integration_context_json);
      const reply =
        app.get('slackBot')?.replyTarget(freshSession.id, turnId) ??
        app.get('slackBot')?.replyTarget(freshSession.id);
      const channel = slackContext.channel_id || slackContext.chat_id || reply?.channel;
      const threadTs = slackContext.thread_ts || slackContext.message_thread_id || reply?.threadTs;
      if (!channel) {
        await delay(100, abortSignal);
        continue;
      }
      toolArgs = {
        text: MOCK_E2E_QUICK_TURN_SUMMARY,
        ...(channel ? { channel: String(channel) } : {}),
        ...(threadTs ? { thread_ts: String(threadTs) } : {}),
      };
      if (slackApp?.bot_token && channel) {
        try {
          await slackPostMessage(slackApp.bot_token, {
            channel: String(channel),
            text: MOCK_E2E_QUICK_TURN_SUMMARY,
            threadTs: threadTs ? String(threadTs) : undefined,
          });
          posted = true;
          rawResult = { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
        } catch (err) {
          rawResult = {
            content: [{ type: 'text', text: err?.message ?? 'SlackPostMessage failed' }],
          };
        }
      } else {
        const ctx = createSessionAgentContext(freshSession, app, {
          slackApps: slackApp ? [slackApp, ...slackApps] : slackApps,
          callerAgent: agent ? { ...agent, active_turn_id: turnId } : agent,
        });
        const tool = createSlackPostMessageTool(ctx);
        rawResult = await tool.handler(toolArgs);
        posted = baguetteMcpToolSucceeded(rawResult);
      }
      if (!posted) await delay(100, abortSignal);
    }
    if (rawResult != null) {
      await runMockTool(writer, abortSignal, {
        callId: turnId != null ? `mock-slack-post-${turnId}` : 'mock-slack-post',
        name: 'mcp__baguette__SlackPostMessage',
        args: toolArgs,
        rawResult: unwrapMcpToolResultText(rawResult),
        isError: !posted,
      });
    }
  }
  await writer.appendAssistantText(MOCK_E2E_QUICK_TURN_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

const MOCK_E2E_SLOW_TURN_DELAY_MS = 2500;

/**
 * Stays in running state briefly regardless of MOCK_AGENT_STEP_DELAY_MS so tests
 * verifying in-flight UI (e.g. composer Running/Idle sections) observe the overlap.
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockSlowTurn({ writer, abortSignal }) {
  await writer.appendThinking('E2E slow mock turn…');
  await delay(MOCK_E2E_SLOW_TURN_DELAY_MS, abortSignal);
  await writer.appendAssistantText(MOCK_E2E_SLOW_TURN_SUMMARY);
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

async function findMockPresetId(db, userId, { context = 'subagent' } = {}) {
  const allowCol = context === 'new_session' ? 'p.for_new_sessions' : 'p.for_subagents';
  const rows = await db('agent_model_presets as p')
    .join('agent_configs as c', 'c.id', 'p.agent_config_id')
    .where({ 'p.user_id': userId, 'p.enabled': 1, 'c.sdk': 'mock' })
    .whereNull('c.deleted_at')
    .where(allowCol, 1)
    .orderBy('p.id', 'desc')
    .select('p.id', 'p.description');
  const e2e = rows.find((r) =>
    String(r.description ?? '').includes(MOCK_E2E_SUBAGENT_PRESET_DESCRIPTION)
  );
  return (e2e ?? rows[0])?.id ?? null;
}

/**
 * Primary builder turn: real StartSubagent (MCP flag) for e2e session-agent coverage.
 * @param {import('../../shared/message-stream-writer.ts').MessageStreamWriter} writer
 */
async function runMockSubagentE2eTurn({
  app,
  session,
  userId,
  writer,
  abortSignal,
  turnId,
  notifyParent = false,
  summary = MOCK_E2E_SUBAGENT_SUMMARY,
}) {
  await writer.appendThinking('Calling StartSubagent for e2e…');
  await delay(mockStepDelayMs(), abortSignal);

  const callId =
    turnId != null ? `mock-mcp-start-subagent-${turnId}` : `mock-mcp-start-subagent-${Date.now()}`;
  const toolArgs = {
    name: MOCK_E2E_SUBAGENT_NAME,
    initial_prompt: MOCK_E2E_QUICK_TURN_PROMPT,
    ...(notifyParent ? { notify_parent: true, attach: false } : {}),
  };
  await writer.startTool(callId, 'mcp__baguette__StartSubagent', toolArgs);
  try {
    const db = app.get('db');
    const settings = await resolveEffectiveSubagentDefaultSettings(db, userId);
    const mode = normalizeSubagentDefaultMode(settings.mode);
    let preset_model_id;
    if (mode === SUBAGENT_DEFAULT_PRESET) {
      preset_model_id = await findMockPresetId(db, userId, { context: 'subagent' });
      if (preset_model_id == null) {
        throw new Error('No e2e subagent preset configured');
      }
    }
    const parentAgent = await db('agents').where({ session_id: session.id, is_primary: 1 }).first();
    const result = await app.service('agents').startSubagent(
      {
        session_id: session.id,
        name: MOCK_E2E_SUBAGENT_NAME,
        initial_prompt: MOCK_E2E_QUICK_TURN_PROMPT,
        wait_for_completion: false,
        ...(notifyParent ? { notify_parent: true } : {}),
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

  await writer.appendAssistantText(summary);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

async function runMockGlobalCreateSubagentSessionTurn({
  app,
  session,
  agent,
  userId,
  writer,
  abortSignal,
  turnId,
}) {
  const user = await app.service('users').get(userId, {});
  const accountCtx = createAccountContext(user, app, {
    callerSession: session,
    callerAgent: agent ? { ...agent, active_turn_id: turnId } : null,
  });
  const callSuffix = turnId != null ? String(turnId) : String(Date.now());

  const listReposResult = await createListReposTool(accountCtx).handler({});
  await runMockTool(writer, abortSignal, {
    callId: `mock-global-list-repos-${callSuffix}`,
    name: 'mcp__baguette__ListRepos',
    args: {},
    rawResult: unwrapMcpToolResultText(listReposResult),
    isError: !baguetteMcpToolSucceeded(listReposResult),
  });

  const parsedRepos = JSON.parse(unwrapMcpToolResultText(listReposResult) || '{}');
  const firstRepo = parsedRepos?.repos?.[0];
  if (!firstRepo?.id) {
    throw new Error('No repository available for global CreateSession e2e turn');
  }

  const db = app.get('db');
  const settings = await resolveEffectiveSubagentDefaultSettings(db, userId);
  const mode = normalizeSubagentDefaultMode(settings.mode);
  let preset_model_id;
  if (mode === SUBAGENT_DEFAULT_PRESET) {
    preset_model_id = await findMockPresetId(db, userId, { context: 'new_session' });
  }

  const createArgs = {
    repo_id: firstRepo.id,
    base_branch: firstRepo.default_branch || 'main',
    initial_prompt: MOCK_E2E_SUBAGENT_NOTIFY_PROMPT,
    notify_parent: true,
    ...(preset_model_id != null ? { preset_model_id } : {}),
  };
  const createResult = await createCreateSessionTool(accountCtx).handler(createArgs);
  await runMockTool(writer, abortSignal, {
    callId: `mock-global-create-session-${callSuffix}`,
    name: 'mcp__baguette__CreateSession',
    args: createArgs,
    rawResult: unwrapMcpToolResultText(createResult),
    isError: !baguetteMcpToolSucceeded(createResult),
  });

  await writer.appendAssistantText(MOCK_E2E_GLOBAL_CREATE_SESSION_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

async function runMockGlobalFollowupSubagentTurn({
  app,
  session,
  agent,
  userId,
  writer,
  abortSignal,
  turnId,
}) {
  const user = await app.service('users').get(userId, {});
  const accountCtx = createAccountContext(user, app, {
    callerSession: session,
    callerAgent: agent ? { ...agent, active_turn_id: turnId } : null,
  });
  const callSuffix = turnId != null ? String(turnId) : String(Date.now());

  const searchArgs = { is_global: false, limit: 10 };
  const searchResult = await createSearchSessionsTool(accountCtx).handler(searchArgs);
  await runMockTool(writer, abortSignal, {
    callId: `mock-global-search-sessions-${callSuffix}`,
    name: 'mcp__baguette__SearchSessions',
    args: searchArgs,
    rawResult: unwrapMcpToolResultText(searchResult),
    isError: !baguetteMcpToolSucceeded(searchResult),
  });

  const parsedSearch = JSON.parse(unwrapMcpToolResultText(searchResult) || '{}');
  const childSession = (parsedSearch?.sessions ?? [])[0];
  if (!childSession?.id) {
    throw new Error('No child repo session found for global follow-up e2e turn');
  }

  const msgArgs = {
    session_id: childSession.id,
    text: MOCK_E2E_SUBAGENT_FOLLOWUP_PROMPT,
    notify_parent: true,
  };
  const msgResult = await createCreateAgentMessageTool(accountCtx).handler(msgArgs);
  await runMockTool(writer, abortSignal, {
    callId: `mock-global-followup-msg-${callSuffix}`,
    name: 'mcp__baguette__CreateAgentMessage',
    args: msgArgs,
    rawResult: unwrapMcpToolResultText(msgResult),
    isError: !baguetteMcpToolSucceeded(msgResult),
  });

  await writer.appendAssistantText(MOCK_E2E_GLOBAL_FOLLOWUP_SENT_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

async function runMockSubagentFollowupTurn({
  app,
  session,
  agent,
  userId,
  writer,
  abortSignal,
  turnId,
}) {
  const db = app.get('db');
  const user = await app.service('users').get(userId, {});
  const activeAgent = agent ? { ...agent, active_turn_id: turnId } : null;
  const accountCtx = createAccountContext(user, app, {
    callerSession: session,
    callerAgent: activeAgent,
  });
  const callSuffix = turnId != null ? String(turnId) : String(Date.now());

  const subagent = await db('agents')
    .where({ session_id: session.id, agent_type: 'subagent', parent_agent_id: agent.id })
    .orderBy('id', 'desc')
    .first();
  if (!subagent) {
    throw new Error('No subagent found for follow-up e2e turn');
  }

  const msgArgs = {
    session_id: session.id,
    agent_ref: subagent.ref,
    text: MOCK_E2E_SUBAGENT_FOLLOWUP_TURN_PROMPT,
  };
  const msgResult = await createCreateAgentMessageTool(accountCtx).handler(msgArgs);
  await runMockTool(writer, abortSignal, {
    callId: `mock-builder-followup-subagent-${callSuffix}`,
    name: 'mcp__baguette__CreateAgentMessage',
    args: msgArgs,
    rawResult: unwrapMcpToolResultText(msgResult),
    isError: !baguetteMcpToolSucceeded(msgResult),
  });

  await writer.appendAssistantText(MOCK_E2E_SUBAGENT_FOLLOWUP_DISPATCHED_SUMMARY);
  await writer.flushAssistant();
  await persistMockTurnResult(writer);
  return {};
}

async function runMockSimpleTextTurn({ writer, abortSignal, text }) {
  await delay(mockStepDelayMs(), abortSignal);
  await writer.appendAssistantText(text);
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
    return runMockQuickTurn({ session, app, agent, writer, abortSignal, turnId });
  }
  if (scenario === 'slow') {
    return runMockSlowTurn({ writer, abortSignal });
  }
  if (scenario === 'commands') {
    return runMockSimpleTextTurn({
      writer,
      abortSignal,
      text: mockAgentCommandsMessage(),
    });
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
  if (scenario === 'subagent-notify-e2e') {
    if (!app || userId == null) {
      throw new Error('subagent-notify-e2e mock turn requires app and userId');
    }
    return runMockSubagentE2eTurn({
      app,
      session,
      userId,
      writer,
      abortSignal,
      turnId,
      notifyParent: true,
      summary: MOCK_E2E_SUBAGENT_NOTIFY_SUMMARY,
    });
  }
  if (scenario === 'global-create-subagent-session-e2e') {
    return runMockGlobalCreateSubagentSessionTurn({
      app,
      session,
      agent,
      userId,
      writer,
      abortSignal,
      turnId,
    });
  }
  if (scenario === 'global-followup-subagent-e2e') {
    return runMockGlobalFollowupSubagentTurn({
      app,
      session,
      agent,
      userId,
      writer,
      abortSignal,
      turnId,
    });
  }
  if (scenario === 'subagent-followup-e2e') {
    return runMockSubagentFollowupTurn({
      app,
      session,
      agent,
      userId,
      writer,
      abortSignal,
      turnId,
    });
  }
  if (scenario === 'subagent-followup-turn-e2e') {
    return runMockSimpleTextTurn({
      writer,
      abortSignal,
      text: MOCK_E2E_SUBAGENT_FOLLOWUP_TURN_SUMMARY,
    });
  }
  if (scenario === 'subagent-wakeup-e2e') {
    return runMockSimpleTextTurn({
      writer,
      abortSignal,
      text: MOCK_E2E_SUBAGENT_WAKEUP_SUMMARY,
    });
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
