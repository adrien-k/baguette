import { describe, it, expect, vi, beforeEach } from 'vitest';

// Override global setup.js mock for claude-agent-sdk so tool() and createSdkMcpServer work
vi.mock('@anthropic-ai/claude-agent-sdk', () => {
  const tool = (name, description, inputSchema, handler) => ({
    name,
    description,
    inputSchema,
    handler,
  });
  const createSdkMcpServer = vi.fn((opts) => ({ name: opts.name, tools: opts.tools }));
  return { tool, createSdkMcpServer };
});

vi.mock('child_process', () => ({
  execFile: vi.fn((_cmd, _args, _opts, cb) => cb(null, { stdout: '', stderr: '' })),
}));

vi.mock('../github.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    gitPull: vi.fn(),
    gitPush: vi.fn(),
    gitFetch: vi.fn(),
    upsertPR: vi.fn(),
    getOpenPR: vi.fn().mockResolvedValue(null),
    getOpenPRByNumber: vi.fn().mockResolvedValue({ title: 'PR title', body: 'PR body' }),
    listRepoPRs: vi.fn(),
    listRepoTags: vi.fn(),
    getPRComments: vi.fn(),
    createPRComment: vi.fn(),
    createPRLineComment: vi.fn(),
    editPRComment: vi.fn(),
    createPRReview: vi.fn(),
    getPRWorkflows: vi.fn(),
    getPRWorkflowLogs: vi.fn(),
    markPRReady: vi.fn().mockResolvedValue(undefined),
    mergePR: vi.fn().mockResolvedValue(undefined),
    closePR: vi.fn().mockResolvedValue(undefined),
    reopenPR: vi.fn().mockResolvedValue(undefined),
    getPRStatus: vi.fn().mockResolvedValue('open'),
  };
});

vi.mock('../baguette-config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, loadBaguetteConfig: vi.fn().mockResolvedValue(null) };
});

vi.mock('../agent-settings.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getGithubToken: vi.fn(() => 'ghtoken') };
});
vi.mock('../logger.js', () => ({ default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('../../config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual };
});
vi.mock('../prompts/loadPrompt.js', () => ({ default: vi.fn().mockResolvedValue('prompt text') }));
vi.mock('../port-utils.js', () => ({ isPortListening: vi.fn().mockResolvedValue(false) }));

import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { execFile } from 'child_process';
import {
  gitPull,
  gitPush,
  gitFetch,
  listRepoPRs,
  listRepoTags,
  getOpenPRByNumber,
  getPRComments,
  createPRComment,
  createPRLineComment,
  editPRComment,
  createPRReview,
  getPRWorkflows,
  getPRWorkflowLogs,
  markPRReady,
  mergePR,
  closePR,
  reopenPR,
  getPRStatus,
  BAGUETTE_DESCRIPTION_MARKER,
} from '../github.js';
import { loadBaguetteConfig } from '../baguette-config.js';
import { isPortListening } from '../port-utils.js';
import { buildBaguetteToolList } from '../mcp/server.js';
import { loadConfiguredSlackApps } from '../mcp/lib/slack.js';
import { claudeAgentSdkPlugin } from '../../agent-sdks/claude/index.js';
import { createSessionAgentContext } from '../mcp/lib/session-agent-context.js';
import { createGitPushTool } from '../mcp/tools/git-push.js';
import { gitHubOriginFromFullName } from '../../../shared/repo-origin.js';
import { getGithubToken } from '../agent-settings.js';

// ─── Helpers ───────────────────────────────────────────────────────────────

const DEFAULT_SESSION = {
  id: 1,
  short_id: 'test',
  user_id: 1,
  repo_id: 7,
  pr_url: null,
  pr_number: null,
  remote_branch: null,
  local_branch: null,
  repo_full_name: 'owner/repo',
  base_branch: 'main',
  session_path: '/tmp/wt',
  auto_push: 1,
};
const SESSION_HEADER = '*Posted by baguette - Agent, session 1:*\n\n';
const INTERNAL_PATCH_PARAMS = { provider: undefined, user: { id: 1 } };

/** Minimal in-memory task for AwaitDetachedTask (mirrors Task.onLog / onExit). */
function makeAwaitableTask({
  id = 42,
  session_id = 1,
  label = 'Run tests',
  exitCode = 0,
  stdout = '',
  stderr = '',
  alreadyExited = false,
} = {}) {
  const logBuffer = [];
  if (stdout) logBuffer.push({ stream: 'stdout', data: stdout });
  if (stderr) logBuffer.push({ stream: 'stderr', data: stderr });
  let status = alreadyExited ? 'exited' : 'running';
  let exit_code = alreadyExited ? exitCode : null;
  const exitListeners = [];

  return {
    id,
    session_id,
    label,
    status,
    exit_code,
    onLog(fn) {
      for (const entry of logBuffer) fn(id, entry.stream, entry.data);
      return () => {};
    },
    onExit(fn) {
      if (status === 'exited' || status === 'stopped') {
        fn(id, exit_code);
        return () => {};
      }
      exitListeners.push(fn);
      if (!alreadyExited) {
        setImmediate(() => {
          status = 'exited';
          exit_code = exitCode;
          for (const listener of exitListeners) listener(id, exitCode);
        });
      }
      return () => {};
    },
  };
}

/** Simulates a task that calls onLog/onExit callbacks asynchronously. */
function makeTaskCreate({ exitCode = 0, stdout = '', stderr = '' } = {}) {
  return vi.fn().mockImplementation((data) => {
    // Mirrors TasksService.create(), which defaults the label to the task key.
    const task = { id: 99, label: data.label ?? data.task_key ?? null, status: 'waiting' };
    setImmediate(() => {
      if (stdout) data.onLog?.(task.id, 'stdout', stdout);
      if (stderr) data.onLog?.(task.id, 'stderr', stderr);
      setImmediate(() => data.onExit?.(task.id, exitCode));
    });
    return Promise.resolve(task);
  });
}

function makeApp(
  sessionData,
  {
    tasksCreate,
    tasksGetTask,
    tasksFilterTasks,
    tasksFindLatestTaskByTaskKey,
    usageRows = [],
    repoOverrides = {},
    sessionsById = {},
    reposById = {},
    userRow = { id: 1, access_token: 'tok' },
  } = {}
) {
  let sessionSnapshot = {
    ...DEFAULT_SESSION,
    ...sessionData,
    user_id: sessionData.user_id ?? DEFAULT_SESSION.user_id,
  };
  const mockPatch = vi.fn().mockImplementation(async (id, data) => {
    sessionSnapshot = { ...sessionSnapshot, ...data, id };
    return sessionSnapshot;
  });
  const mockGetTaskEnv = vi.fn().mockResolvedValue({});
  const mockCreate = tasksCreate ?? vi.fn().mockResolvedValue({ id: 99 });
  const mockGetTask = tasksGetTask ?? vi.fn().mockReturnValue(null);
  const mockFilterTasks = tasksFilterTasks ?? vi.fn().mockReturnValue([]);
  const mockFindLatestTaskByTaskKey = tasksFindLatestTaskByTaskKey ?? vi.fn().mockReturnValue(null);
  const mockEmit = vi.fn();
  const emptyUsageQuery = () => {
    const chain = {
      where: () => chain,
      select: () => chain,
      sum: () => chain,
      groupBy: () => chain,
      groupByRaw: () => chain,
      orderBy: () => chain,
      then(onFulfilled, onRejected) {
        return Promise.resolve(usageRows).then(onFulfilled, onRejected);
      },
    };
    return chain;
  };
  const db = (table) => {
    if (table === 'sessions')
      return {
        where: (clause) => ({
          first: async () => {
            const target = clause?.id != null ? sessionsById[clause.id] : null;
            return target ? { ...target } : { ...sessionSnapshot };
          },
        }),
      };
    if (table === 'users') return { where: () => ({ first: async () => ({ ...userRow }) }) };
    if (table === 'repos')
      return {
        where: (clause) => ({
          first: async () => {
            const target = clause?.id != null ? reposById[clause.id] : null;
            if (target) return { ...target };
            const fullName = sessionSnapshot.repo_full_name ?? 'owner/repo';
            return {
              id: sessionSnapshot.repo_id ?? 7,
              full_name: fullName,
              default_branch: 'main',
              origin: gitHubOriginFromFullName(fullName),
              access_mode: 'github',
              ...repoOverrides,
            };
          },
        }),
      };
    if (table === 'usage') return emptyUsageQuery();
    return { where: () => ({ first: async () => null }) };
  };
  db.raw = (sql) => sql;
  const sessionsService = {
    patch: mockPatch,
    get: async (id) => ({ ...sessionSnapshot, id: Number(id) }),
    getInterpolateOpts: async () => ({}),
    getInterpolatedConfigValue: async (_id, value) => value,
    getTaskEnv: mockGetTaskEnv,
    create: mockCreate,
    emit: mockEmit,
  };
  const app = {
    get: (key) => (key === 'db' ? db : null),
    service: (name) => {
      if (name === 'users') return { get: async () => ({ ...userRow }) };
      if (name === 'tasks')
        return {
          getTask: mockGetTask,
          filterTasks: mockFilterTasks,
          listTasksForSession: () => [],
          findLatestTaskByTaskKey: mockFindLatestTaskByTaskKey,
          create: mockCreate,
        };
      if (name === 'sessions') return sessionsService;
      return { patch: mockPatch, getTaskEnv: mockGetTaskEnv, create: mockCreate };
    },
  };
  return {
    app,
    mockPatch,
    mockGetTaskEnv,
    mockCreate,
    mockGetTask,
    mockFilterTasks,
    mockEmit,
  };
}

async function buildServer(sessionOverrides = {}, appOpts = {}, { agent = null } = {}) {
  const sessionRow = { ...DEFAULT_SESSION, ...sessionOverrides };
  const { app, mockPatch, mockGetTaskEnv, mockCreate, mockGetTask, mockFilterTasks } = makeApp(
    sessionRow,
    appOpts
  );
  const slackApps = await loadConfiguredSlackApps(app);
  claudeAgentSdkPlugin.adaptTools(
    await buildBaguetteToolList(sessionRow, app, { slackApps, agent })
  );
  const tools = createSdkMcpServer.mock.calls[0][0].tools;
  return { tools, mockPatch, mockGetTaskEnv, mockCreate, mockGetTask, mockFilterTasks };
}

function buildStandaloneGitPrTools(sessionOverrides = {}, appOpts = {}) {
  const sessionRow = { ...DEFAULT_SESSION, ...sessionOverrides };
  const { app, mockPatch, mockGetTaskEnv, mockCreate, mockGetTask, mockFilterTasks, mockEmit } =
    makeApp(sessionRow, appOpts);
  const ctx = createSessionAgentContext(sessionRow, app);
  const tools = [createGitPushTool(ctx)];
  return { tools, mockPatch, mockGetTaskEnv, mockCreate, mockGetTask, mockFilterTasks, mockEmit };
}

function callTool(tools, name, args = {}) {
  const t = tools.find((t) => t.name === name);
  if (!t) throw new Error(`Tool '${name}' not found`);
  return t.handler(args, null);
}

function parseResult(res) {
  return JSON.parse(res.content[0].text);
}

// ─── Tests ──────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
});

describe('builder MCP tool registry', () => {
  it('includes GitPush for repo sessions without force options', async () => {
    const { tools } = await buildServer();
    const names = tools.map((t) => t.name);
    expect(names).toContain('GitPush');
    expect(names).not.toContain('PrUpsert');
    expect(names).toContain('UpdateSession');
    expect(names).toContain('ConfigureMcpServer');
    expect(names).toContain('RequestMcpServer');
    expect(names).toContain('StartReview');
    expect(names).toContain('SessionCost');
    expect(names).toContain('SystemStats');
    expect(names).toContain('ContinueReview');
    const push = tools.find((t) => t.name === 'GitPush');
    expect(push.description).toMatch(/not for a normal turn/i);
    expect(push.description).toMatch(/approval/i);
    expect(push.description).toMatch(/isolated subagent/i);
    expect(push.description).toMatch(/source_branch/);
  });

  it('keeps GitHub PR tools for github remotes with a token', async () => {
    const { tools } = await buildServer();
    const names = tools.map((t) => t.name);
    expect(names).toContain('GetGithubPr');
    expect(names).toContain('PrAction');
    expect(names).toContain('PrComments');
    expect(names).toContain('GitPull');
    const update = tools.find((t) => t.name === 'UpdateSession');
    expect(update.description).toMatch(/syncs title and description to GitHub/i);
  });

  it('omits PR tools without a token and keeps GitPull', async () => {
    getGithubToken.mockReturnValue(null);
    const { tools } = await buildServer(
      {},
      {
        userRow: { id: 1 },
        repoOverrides: {
          access_mode: 'github',
          origin: 'https://github.com/acme/app.git',
        },
      }
    );
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('GetGithubPr');
    expect(names).not.toContain('PrAction');
    expect(names).not.toContain('PrComments');
    expect(names).not.toContain('PrReview');
    expect(names).not.toContain('ListGithubPrs');
    expect(names).not.toContain('PrWorkflows');
    expect(names).toContain('GitPull');
    expect(names).toContain('GitFetch');
    expect(names).toContain('UpdateSession');
    const update = tools.find((t) => t.name === 'UpdateSession');
    expect(update.description).not.toMatch(/syncs title and description to GitHub/i);
    getGithubToken.mockReturnValue('ghtoken');
  });

  it('omits GitPull and PR tools for local repos', async () => {
    const { tools } = await buildServer(
      {},
      {
        repoOverrides: {
          access_mode: 'local',
          origin: null,
        },
      }
    );
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('GitPull');
    expect(names).not.toContain('GitFetch');
    expect(names).not.toContain('GetGithubPr');
    expect(names).not.toContain('PrAction');
    expect(names).not.toContain('PrComments');
    expect(names).toContain('UpdateSession');
    expect(names).toContain('CurrentSessionInfo');
  });

  it('omits session-shipping tools for subagent turns', async () => {
    const { tools } = await buildServer({}, {}, { agent: { agent_type: 'subagent' } });
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('UpdateSession');
    expect(names).not.toContain('StartSubagent');
    // Session shipping stays with the parent builder: pushes can retarget
    // remote_branch and open the Push modal, which is the parent's decision.
    expect(names).not.toContain('GitPush');
    // Fleet orchestration stays with the parent: subagents must not stop sessions
    // (including their own parent's turn), arm wake-ups, or inspect/await other sessions.
    expect(names).not.toContain('UnwatchAgent');
    expect(names).not.toContain('GetSessionStatus');
    expect(names).toContain('GetSession');
    expect(names).toContain('CreatePlan');
    expect(names).toContain('StartPlan');
    expect(names).toContain('ListPlans');
    expect(names).toContain('EditPlan');
    expect(names).toContain('CompletePlan');
    expect(names).toContain('ListAgents');
    expect(names).toContain('WatchAgent');
    expect(names).toContain('StopAgent');
    expect(names).toContain('CurrentSessionInfo');
    expect(names).toContain('SessionCost');
    expect(names).toContain('SystemStats');
    expect(names).toContain('GetGithubPr');
    expect(names).toContain('RunTask');
    expect(names).toContain('ConfigureMcpServer');
    expect(names).toContain('RequestMcpServer');
    expect(names).toContain('CreateIssue');
    expect(names).toContain('UpdateIssue');
    expect(names).not.toContain('UpdateIssueStatus');
    expect(names).not.toContain('CloseIssue');
    expect(names).not.toContain('StartReview');
    expect(names).not.toContain('ContinueReview');
    expect(names).not.toContain('PrAction');
  });

  it('plan and todo tool descriptions tell agents CreatePlan does not attach and to complete todos', async () => {
    const { tools } = await buildServer();
    const desc = (name) => tools.find((t) => t.name === name)?.description ?? '';
    expect(desc('CreatePlan')).toMatch(/does not attach/i);
    expect(desc('StartPlan')).toMatch(/Run the plan/i);
    expect(desc('ListPlans')).toMatch(/ListPlans|plan_id/i);
    expect(desc('CompletePlan')).toMatch(/completed/);
    expect(desc('DeleteTodo')).toMatch(/Prefer UpdateTodo with status completed/);
  });
});

describe('global sessions', () => {
  it('omits git and PR write tools, keeps read-only PR inspection', async () => {
    const { tools } = await buildServer({ is_global: true, repo_full_name: '', repo_id: null });
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('StartSubagent');
    expect(names).not.toContain('GitPull');
    expect(names).not.toContain('GitFetch');
    expect(names).not.toContain('GitPush');
    expect(names).not.toContain('PrUpsert');
    // Read-only PR tools stay available for orchestrating child repo sessions.
    expect(names).toContain('GetGithubPr');
    expect(names).toContain('PrComments');
    expect(names).toContain('PrWorkflows');
    expect(names).toContain('PrWorkflowLogs');
    expect(names).toContain('ListGithubPrs');
    expect(names).toContain('ListGithubTags');
    // Write tools stay excluded.
    expect(names).not.toContain('PrComment');
    expect(names).not.toContain('PrReview');
    expect(names).not.toContain('AddGithubLabel');
    expect(names).not.toContain('PrAction');
    expect(names).not.toContain('PrMarkCommentViewed');
    expect(names).toContain('ListRunningTasks');
    expect(names).not.toContain('ConfigRepoPrompt');
    expect(names).not.toContain('ListProjectCommands');
    expect(names).not.toContain('RunTask');
    expect(names).not.toContain('AwaitDetachedTask');
    expect(names).toContain('UpdateSession');
    expect(names).toContain('CurrentSessionInfo');
    expect(names).toContain('SessionCost');
    expect(names).toContain('SystemStats');
    expect(names).toContain('ListMissingModelPrices');
    expect(names).toContain('UpdateModelPricing');
    expect(names).toContain('RecomputeUsageCosts');
    expect(names).toContain('ListIssues');
    expect(names).not.toContain('ReadIssue');
    expect(names).toContain('UpdateIssueStatus');
    expect(names).toContain('CreateIssue');
    expect(names).toContain('UpdateIssue');
    expect(names).not.toContain('CloseIssue');
  });

  it('global session inspects a child repo session PR via session_id', async () => {
    const child = {
      ...DEFAULT_SESSION,
      id: 5,
      pr_number: 7,
      remote_branch: 'feat/child',
      repo_full_name: 'owner/repo',
      repo_id: 7,
    };
    const { tools } = await buildServer(
      { is_global: true, repo_full_name: '', repo_id: null },
      {
        sessionsById: { 5: child },
        reposById: {
          7: {
            id: 7,
            full_name: 'owner/repo',
            origin: gitHubOriginFromFullName('owner/repo'),
            access_mode: 'github',
          },
        },
      }
    );

    getPRComments.mockResolvedValueOnce({ issueComments: [], reviewComments: [] });
    const comments = parseResult(await callTool(tools, 'PrComments', { session_id: 5 }));
    expect(comments.ok).toBe(true);
    expect(getPRComments).toHaveBeenCalledWith('ghtoken', 'owner/repo', 7);

    listRepoPRs.mockResolvedValueOnce([]);
    const prs = parseResult(await callTool(tools, 'ListGithubPrs', { session_id: 5 }));
    expect(prs.ok).toBe(true);
    expect(listRepoPRs).toHaveBeenCalledWith('ghtoken', 'owner/repo', {
      state: 'open',
      author: undefined,
      label: undefined,
      base: undefined,
      text: undefined,
    });

    getPRWorkflows.mockResolvedValueOnce({ runs: [], checks: [] });
    const checks = parseResult(await callTool(tools, 'PrWorkflows', { session_id: 5 }));
    expect(checks.ok).toBe(true);
    expect(getPRWorkflows).toHaveBeenCalledWith(
      'ghtoken',
      'owner/repo',
      'feat/child',
      expect.objectContaining({ prNumber: 7 })
    );

    listRepoTags.mockResolvedValueOnce([]);
    const tags = parseResult(await callTool(tools, 'ListGithubTags', { session_id: 5 }));
    expect(tags.ok).toBe(true);
    expect(listRepoTags).toHaveBeenCalledWith('ghtoken', 'owner/repo');
  });

  it('global session without session_id gets a clear targeting error', async () => {
    const { tools } = await buildServer({ is_global: true, repo_full_name: '', repo_id: null });
    const result = parseResult(await callTool(tools, 'PrComments'));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/pass session_id of a repo session/i);
  });

  it('cross-session PR inspection rejects a session owned by another user', async () => {
    const child = { ...DEFAULT_SESSION, id: 5, user_id: 999, pr_number: 7 };
    const { tools } = await buildServer(
      { is_global: true, repo_full_name: '', repo_id: null },
      { sessionsById: { 5: child } }
    );
    const result = parseResult(await callTool(tools, 'PrComments', { session_id: 5 }));
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Session not found');
  });

  it('repo session triages another owned session via session_id', async () => {
    const other = {
      ...DEFAULT_SESSION,
      id: 6,
      pr_number: null,
      remote_branch: 'feat/other',
      repo_full_name: 'owner/repo',
    };
    const { tools } = await buildServer({}, { sessionsById: { 6: other } });
    getPRWorkflows.mockResolvedValueOnce({ runs: [], checks: [] });
    const result = parseResult(await callTool(tools, 'PrWorkflows', { session_id: 6 }));
    expect(result.ok).toBe(true);
    expect(getPRWorkflows).toHaveBeenCalledWith(
      'ghtoken',
      'owner/repo',
      'feat/other',
      expect.objectContaining({ prNumber: undefined })
    );
  });
});

describe('CurrentSessionInfo', () => {
  it('returns worktree path and branches for repo sessions', async () => {
    const { tools } = await buildServer({
      base_branch: 'develop',
      local_branch: 'feat/x',
      remote_branch: 'feat/x-remote',
    });
    const result = parseResult(await callTool(tools, 'CurrentSessionInfo'));
    expect(result.ok).toBe(true);
    expect(result.session_path).toBe('/tmp/wt');
    expect(result.base_branch).toBe('develop');
    expect(result.remote_branch).toBe('feat/x-remote');
    expect(result.git_diff_against_base).toBe('git diff origin/develop...HEAD');
    expect(result.local_branch).toBe('feat/x');
    expect(result.session_branch).toBeUndefined();
    expect(result.git_commits_to_push).toBe('git rev-list --count origin/feat/x-remote..HEAD');
    expect(result.git_commits_not_on_any_remote).toBe('git rev-list --count HEAD --not --remotes');
    expect(result.git_commits_behind_remote).toBe(
      'git rev-list --count HEAD..origin/feat/x-remote'
    );
    expect(result.repo_access_mode).toBe('github');
    expect(result.git_remote).toBe('https://github.com/owner/repo.git');
    expect(result.github_api_available).toBe(true);
  });

  it('reports github_api_available false without a token', async () => {
    getGithubToken.mockReturnValue(null);
    const { tools } = await buildServer(
      {},
      {
        userRow: { id: 1 },
        repoOverrides: {
          access_mode: 'github',
          origin: 'https://github.com/acme/app.git',
        },
      }
    );
    const result = parseResult(await callTool(tools, 'CurrentSessionInfo'));
    expect(result.repo_access_mode).toBe('github');
    expect(result.git_remote).toBe('https://github.com/acme/app.git');
    expect(result.github_api_available).toBe(false);
    const info = tools.find((t) => t.name === 'CurrentSessionInfo');
    expect(info.description).not.toContain('GetGithubPr');
    expect(info.description).toMatch(/source of title and description/i);
    getGithubToken.mockReturnValue('ghtoken');
  });

  it('returns local access fields with no remote', async () => {
    const { tools } = await buildServer(
      {},
      {
        repoOverrides: {
          access_mode: 'local',
          origin: null,
        },
      }
    );
    const result = parseResult(await callTool(tools, 'CurrentSessionInfo'));
    expect(result.repo_access_mode).toBe('local');
    expect(result.git_remote).toBeNull();
    expect(result.github_api_available).toBe(false);
  });

  it('omits repo access fields on global sessions', async () => {
    const { tools } = await buildServer({
      is_global: true,
      repo_full_name: '',
      repo_id: null,
      session_path: 'repos',
    });
    const result = parseResult(await callTool(tools, 'CurrentSessionInfo'));
    expect(result.is_global).toBe(true);
    expect(result.repos_path).toMatch(/repos$/);
    expect(result.working_directory_restrictions).toMatch(/read-only file access and web fetch/i);
    expect(result.repo_access_mode).toBeUndefined();
    expect(result.git_remote).toBeUndefined();
    expect(result.github_api_available).toBeUndefined();
  });

  it('returns remote_branch and local_branch separately when they differ', async () => {
    const { tools } = await buildServer({
      base_branch: 'main',
      local_branch: 'feat/shared-abcd1234',
      remote_branch: 'feat/shared',
    });
    const result = parseResult(await callTool(tools, 'CurrentSessionInfo'));
    expect(result.remote_branch).toBe('feat/shared');
    expect(result.local_branch).toBe('feat/shared-abcd1234');
    expect(result.git_commits_to_push).toBe('git rev-list --count origin/feat/shared..HEAD');
  });

  it('does not report .baguette.yaml status (that lives in the build prompt)', async () => {
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'CurrentSessionInfo'));
    expect(result.has_baguette_yaml).toBeUndefined();
    expect(result.baguette_config_notice).toBeUndefined();
  });
});

describe('GetGithubPr', () => {
  it('includes builder issue tools but not CloseIssue', async () => {
    const { tools } = await buildServer();
    const names = tools.map((t) => t.name);
    expect(names).toContain('ListIssues');
    expect(names).not.toContain('ReadIssue');
    expect(names).toContain('CreateIssue');
    expect(names).toContain('UpdateIssue');
    expect(names).toContain('UpdateIssueStatus');
    expect(names).not.toContain('CloseIssue');
  });
  it('returns pr_url: null and a message when no PR exists', async () => {
    const { tools } = await buildServer({ pr_url: null, pr_number: null, remote_branch: 'feat' });
    const result = parseResult(await callTool(tools, 'GetGithubPr'));
    expect(result.ok).toBe(true);
    expect(result.pr_url).toBeNull();
    expect(result.pr_number).toBeNull();
    expect(typeof result.message).toBe('string');
    expect(result.message.length).toBeGreaterThan(0);
  });

  it('returns pr_url and no message when PR exists', async () => {
    const { tools } = await buildServer({
      pr_url: 'https://github.com/owner/repo/pull/42',
      pr_number: 42,
    });
    const result = parseResult(await callTool(tools, 'GetGithubPr'));
    expect(result.ok).toBe(true);
    expect(result.pr_url).toBe('https://github.com/owner/repo/pull/42');
    expect(result.message).toBeUndefined();
  });

  it('returns branch from remote_branch', async () => {
    const { tools } = await buildServer({ remote_branch: 'feat/my-branch' });
    const result = parseResult(await callTool(tools, 'GetGithubPr'));
    expect(result.branch).toBe('feat/my-branch');
  });

  it('falls back to local_branch when remote_branch is null', async () => {
    const { tools } = await buildServer({ remote_branch: null, local_branch: 'created-branch' });
    const result = parseResult(await callTool(tools, 'GetGithubPr'));
    expect(result.branch).toBe('created-branch');
  });

  it('returns title and description fetched from GitHub when PR exists', async () => {
    const body = `${BAGUETTE_DESCRIPTION_MARKER}\n---\n\nGitHub PR body`;
    getOpenPRByNumber.mockResolvedValueOnce({ title: 'GitHub PR title', body });
    const { tools } = await buildServer({
      pr_url: 'https://github.com/owner/repo/pull/42',
      pr_number: 42,
    });
    const result = parseResult(await callTool(tools, 'GetGithubPr'));
    expect(result.title).toBe('GitHub PR title');
    expect(result.description).toBe('GitHub PR body');
    expect(getOpenPRByNumber).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42);
  });

  it('strips marker and returns only baguette content when user prefix is present', async () => {
    const body = `My notes\n\n${BAGUETTE_DESCRIPTION_MARKER}\n---\n\nBaguette summary`;
    getOpenPRByNumber.mockResolvedValueOnce({ title: 'PR', body });
    const { tools } = await buildServer({
      pr_url: 'https://github.com/owner/repo/pull/1',
      pr_number: 1,
    });
    const result = parseResult(await callTool(tools, 'GetGithubPr'));
    expect(result.description).toBe('Baguette summary');
  });

  it('returns null title and description when no PR exists', async () => {
    const { tools } = await buildServer({ pr_url: null, pr_number: null });
    const result = parseResult(await callTool(tools, 'GetGithubPr'));
    expect(result.title).toBeNull();
    expect(result.description).toBeNull();
  });

  it('reads a PR by number when pr_number is passed as a string', async () => {
    getOpenPRByNumber.mockResolvedValueOnce({
      number: 9,
      html_url: 'https://github.com/owner/repo/pull/9',
      title: 'Other PR',
      body: 'Body',
      head: { ref: 'other-branch' },
    });
    const { tools } = await buildServer({ pr_url: null, pr_number: null, remote_branch: 'main' });
    const result = parseResult(await callTool(tools, 'GetGithubPr', { pr_number: '9' }));
    expect(result.title).toBe('Other PR');
    expect(result.pr_number).toBe(9);
    expect(result.branch).toBe('other-branch');
    expect(getOpenPRByNumber).toHaveBeenCalledWith('ghtoken', 'owner/repo', 9);
  });
});

describe('PrAction', () => {
  it('fails when the session has no pull request', async () => {
    const { tools, mockPatch } = await buildServer({ pr_number: null, pr_status: null });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'ready' }));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no pull request/i);
    expect(markPRReady).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('ready fails for merged or closed PRs', async () => {
    for (const pr_status of ['merged', 'closed']) {
      markPRReady.mockClear();
      const { tools } = await buildServer({ pr_number: 42, pr_status });
      const result = parseResult(await callTool(tools, 'PrAction', { action: 'ready' }));
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/closed or merged/i);
      expect(markPRReady).not.toHaveBeenCalled();
    }
  });

  it('ready is a no-op when the PR is already open', async () => {
    const { tools, mockPatch } = await buildServer({ pr_number: 42, pr_status: 'open' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'ready' }));
    expect(result.ok).toBe(true);
    expect(result.unchanged).toBe(true);
    expect(result.pr_status).toBe('open');
    expect(result.pr_number).toBe(42);
    expect(markPRReady).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('marks a draft PR ready and updates pr_status', async () => {
    const { tools, mockPatch } = await buildServer({
      pr_number: 42,
      pr_status: 'draft',
      repo_full_name: 'owner/repo',
    });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'ready' }));
    expect(result.ok).toBe(true);
    expect(result.unchanged).toBe(false);
    expect(result.pr_status).toBe('open');
    expect(markPRReady).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42);
    expect(mockPatch).toHaveBeenCalledWith(
      1,
      { pr_status: 'open' },
      expect.objectContaining(INTERNAL_PATCH_PARAMS)
    );
  });

  it('returns the GitHub error without patching when markPRReady fails', async () => {
    markPRReady.mockRejectedValueOnce(new Error('Pull request is not a draft'));
    const { tools, mockPatch } = await buildServer({ pr_number: 7, pr_status: 'draft' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'ready' }));
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Pull request is not a draft');
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('closes an open PR', async () => {
    const { tools, mockPatch } = await buildServer({ pr_number: 42, pr_status: 'open' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'close' }));
    expect(result.ok).toBe(true);
    expect(result.pr_status).toBe('closed');
    expect(closePR).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42);
    expect(mockPatch).toHaveBeenCalledWith(
      1,
      { pr_status: 'closed' },
      expect.objectContaining(INTERNAL_PATCH_PARAMS)
    );
  });

  it('close is a no-op when already closed', async () => {
    const { tools } = await buildServer({ pr_number: 42, pr_status: 'closed' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'close' }));
    expect(result.ok).toBe(true);
    expect(result.unchanged).toBe(true);
    expect(closePR).not.toHaveBeenCalled();
  });

  it('cannot close a merged PR', async () => {
    const { tools } = await buildServer({ pr_number: 42, pr_status: 'merged' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'close' }));
    expect(result.ok).toBe(false);
    expect(closePR).not.toHaveBeenCalled();
  });

  it('reopens a closed PR and stores GitHub status', async () => {
    getPRStatus.mockResolvedValueOnce('draft');
    const { tools, mockPatch } = await buildServer({ pr_number: 42, pr_status: 'closed' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'reopen' }));
    expect(result.ok).toBe(true);
    expect(result.pr_status).toBe('draft');
    expect(reopenPR).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42);
    expect(mockPatch).toHaveBeenCalledWith(
      1,
      { pr_status: 'draft' },
      expect.objectContaining(INTERNAL_PATCH_PARAMS)
    );
  });

  it('cannot reopen a merged PR', async () => {
    const { tools } = await buildServer({ pr_number: 42, pr_status: 'merged' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'reopen' }));
    expect(result.ok).toBe(false);
    expect(reopenPR).not.toHaveBeenCalled();
  });

  it('squash-merges an open PR', async () => {
    const { tools, mockPatch } = await buildServer({ pr_number: 42, pr_status: 'open' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'merge' }));
    expect(result.ok).toBe(true);
    expect(result.pr_status).toBe('merged');
    expect(markPRReady).not.toHaveBeenCalled();
    expect(mergePR).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42);
    expect(mockPatch).toHaveBeenCalledWith(
      1,
      { pr_status: 'merged' },
      expect.objectContaining(INTERNAL_PATCH_PARAMS)
    );
  });

  it('marks a draft PR ready before merging', async () => {
    const { tools } = await buildServer({ pr_number: 42, pr_status: 'draft' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'merge' }));
    expect(result.ok).toBe(true);
    expect(markPRReady).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42);
    expect(mergePR).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42);
  });

  it('cannot merge a closed PR', async () => {
    const { tools } = await buildServer({ pr_number: 42, pr_status: 'closed' });
    const result = parseResult(await callTool(tools, 'PrAction', { action: 'merge' }));
    expect(result.ok).toBe(false);
    expect(mergePR).not.toHaveBeenCalled();
  });
});

describe('GitPull', () => {
  it('returns ok without calling gitPull when remote_branch is null', async () => {
    const { tools } = await buildServer({ remote_branch: null });
    const result = parseResult(await callTool(tools, 'GitPull'));
    expect(result.ok).toBe(true);
    expect(gitPull).not.toHaveBeenCalled();
  });

  it('calls gitPull with sessionPath, remoteBranch, token and returns result', async () => {
    gitPull.mockResolvedValue({ message: 'Already up to date.' });
    const { tools } = await buildServer({ remote_branch: 'feature-branch' });
    const result = parseResult(await callTool(tools, 'GitPull'));
    expect(result.ok).toBe(true);
    expect(gitPull).toHaveBeenCalledWith(
      '/tmp/wt',
      'feature-branch',
      expect.objectContaining({ mode: 'github', token: 'ghtoken', userId: 1 })
    );
  });
});

describe('GitFetch', () => {
  it('calls gitFetch and returns result', async () => {
    gitFetch.mockResolvedValue({ ok: true });
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'GitFetch', { branch: 'main' }));
    expect(result.ok).toBe(true);
    expect(gitFetch).toHaveBeenCalledWith(
      '/tmp/wt',
      expect.objectContaining({ mode: 'github', token: 'ghtoken', userId: 1 }),
      'main'
    );
  });
});

describe('GitPush', () => {
  it('exposes force and reason options in its schema', async () => {
    const { tools } = buildStandaloneGitPrTools();
    const push = tools.find((t) => t.name === 'GitPush');
    expect(push.schema).toHaveProperty('force');
    expect(push.schema).toHaveProperty('reason');
    expect(push.schema).toHaveProperty('source_branch');
  });

  it('returns ok: false when push is rejected', async () => {
    const err = Object.assign(new Error('push rejected: run git-pull to resolve conflict'), {
      rejected: true,
    });
    gitPush.mockRejectedValue(err);
    const { tools } = buildStandaloneGitPrTools();
    const result = parseResult(await callTool(tools, 'GitPush'));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/conflict/i);
  });

  it('patches session with branch name on success', async () => {
    gitPush.mockResolvedValue({ ok: true, branch: 'feature-branch' });
    const { tools, mockPatch } = buildStandaloneGitPrTools({
      remote_branch: 'feature-branch',
      local_branch: 'feature-branch-test',
    });
    const result = parseResult(await callTool(tools, 'GitPush'));
    expect(result.ok).toBe(true);
    expect(result.branch).toBe('feature-branch');
    expect(gitPush).toHaveBeenCalledWith(
      '/tmp/wt',
      expect.objectContaining({ mode: 'github', token: 'ghtoken', userId: 1 }),
      {
        branch: 'feature-branch',
      }
    );
    expect(mockPatch).toHaveBeenCalledWith(
      1,
      {
        remote_branch: 'feature-branch',
      },
      INTERNAL_PATCH_PARAMS
    );
  });

  it('opens the push approval (no direct push) when auto_push is disabled', async () => {
    const { tools, mockPatch, mockEmit } = buildStandaloneGitPrTools({ auto_push: 0 });
    const result = parseResult(
      await callTool(tools, 'GitPush', { reason: 'user asked to push now' })
    );
    expect(result.ok).toBe(true);
    expect(result.approval_requested).toBe(true);
    expect(typeof result.request_id).toBe('string');
    expect(result.request_id.length).toBeGreaterThan(0);
    expect(result.auto_push_off).toBe(true);
    expect(result.reason).toBe('user asked to push now');
    expect(mockEmit).toHaveBeenCalledWith(
      'push:request',
      expect.objectContaining({
        session_id: 1,
        request_id: result.request_id,
        force_mode: null,
        reason: 'user asked to push now',
        auto_push_off: true,
        agent_request: true,
      })
    );
    expect(gitPush).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('opens the push approval (no direct push) for a non-session branch', async () => {
    const { tools, mockPatch, mockEmit } = buildStandaloneGitPrTools({
      remote_branch: 'feature-branch',
      local_branch: 'feature-branch-test',
    });
    const result = parseResult(
      await callTool(tools, 'GitPush', {
        branch: 'development',
        reason: 'fast-forward development with the finished work',
      })
    );
    expect(result.ok).toBe(true);
    expect(result.approval_requested).toBe(true);
    expect(result.local_branch).toBe('feature-branch');
    expect(result.target_branch).toBe('development');
    expect(mockEmit).toHaveBeenCalledWith(
      'push:request',
      expect.objectContaining({
        session_id: 1,
        branch: 'development',
        force_mode: null,
        reason: 'fast-forward development with the finished work',
        auto_push_off: false,
        agent_request: true,
      })
    );
    expect(gitPush).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it.each([
    ['lease', 'lease'],
    ['force', 'force'],
  ])('opens the push approval (no direct push) for force: %s', async (forceMode) => {
    const { tools, mockPatch, mockEmit } = buildStandaloneGitPrTools();
    const result = parseResult(
      await callTool(tools, 'GitPush', {
        force: forceMode,
        reason: 'align with the rebased history the user requested',
      })
    );
    expect(result.ok).toBe(true);
    expect(result.approval_requested).toBe(true);
    expect(result.force).toBe(forceMode);
    expect(mockEmit).toHaveBeenCalledWith(
      'push:request',
      expect.objectContaining({
        session_id: 1,
        force_mode: forceMode,
        reason: 'align with the rebased history the user requested',
        auto_push_off: false,
        agent_request: true,
      })
    );
    expect(gitPush).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('pushes directly (no approval) for a plain session-branch push with auto-push on', async () => {
    gitPush.mockResolvedValue({ ok: true, branch: 'feature-branch' });
    const { tools, mockEmit } = buildStandaloneGitPrTools({
      remote_branch: 'feature-branch',
      local_branch: 'feature-branch-test',
    });
    const result = parseResult(await callTool(tools, 'GitPush'));
    expect(result.ok).toBe(true);
    expect(result.approval_requested).toBeUndefined();
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('pushes directly to a repo-configured fixed branch without approval', async () => {
    gitPush.mockResolvedValue({ ok: true, branch: 'development' });
    const { tools, mockEmit } = buildStandaloneGitPrTools(
      {
        remote_branch: 'feature-branch',
        local_branch: 'feature-branch-test',
      },
      { repoOverrides: { agent_fixed_push_branches: JSON.stringify(['development']) } }
    );
    const result = parseResult(
      await callTool(tools, 'GitPush', {
        branch: 'development',
        source_branch: 'topic/subagent-work',
      })
    );
    expect(result.ok).toBe(true);
    expect(result.approval_requested).toBeUndefined();
    expect(gitPush).toHaveBeenCalledWith(
      '/tmp/wt',
      expect.objectContaining({ mode: 'github', token: 'ghtoken', userId: 1 }),
      { branch: 'development', sourceBranch: 'topic/subagent-work' }
    );
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('opens approval when auto_push is off even for a fixed target branch', async () => {
    const { tools, mockEmit } = buildStandaloneGitPrTools(
      {
        remote_branch: 'feature-branch',
        local_branch: 'feature-branch-test',
        auto_push: 0,
      },
      { repoOverrides: { agent_fixed_push_branches: JSON.stringify(['development']) } }
    );
    const result = parseResult(
      await callTool(tools, 'GitPush', {
        branch: 'development',
        source_branch: 'topic/subagent-work',
      })
    );
    expect(result.approval_requested).toBe(true);
    expect(result.auto_push_off).toBe(true);
    expect(mockEmit).toHaveBeenCalled();
    expect(gitPush).not.toHaveBeenCalled();
  });

  it('still requires approval for force push to a fixed branch', async () => {
    const { tools, mockEmit } = buildStandaloneGitPrTools(
      {
        remote_branch: 'feature-branch',
        local_branch: 'feature-branch-test',
      },
      { repoOverrides: { agent_fixed_push_branches: JSON.stringify(['development']) } }
    );
    const result = parseResult(
      await callTool(tools, 'GitPush', { branch: 'development', force: 'lease' })
    );
    expect(result.approval_requested).toBe(true);
    expect(mockEmit).toHaveBeenCalled();
    expect(gitPush).not.toHaveBeenCalled();
  });

  it('includes source_branch on the push:request emit payload', async () => {
    const { tools, mockEmit } = buildStandaloneGitPrTools({
      remote_branch: 'feature-branch',
      local_branch: 'feature-branch-test',
    });
    const result = parseResult(
      await callTool(tools, 'GitPush', {
        source_branch: 'topic/subagent-work',
        reason: 'publish the subagent branch to the session remote',
      })
    );
    expect(result.ok).toBe(true);
    expect(result.approval_requested).toBe(true);
    expect(result.source_branch).toBe('topic/subagent-work');
    expect(mockEmit).toHaveBeenCalledWith(
      'push:request',
      expect.objectContaining({
        source_branch: 'topic/subagent-work',
        branch: 'feature-branch',
        agent_request: true,
      })
    );
    expect(gitPush).not.toHaveBeenCalled();
  });
});

describe('UpdateSession', () => {
  it('patches session label and pr_description', async () => {
    const { tools, mockPatch } = await buildServer();
    const result = parseResult(
      await callTool(tools, 'UpdateSession', {
        label: 'New label',
        description: 'Body',
      })
    );
    expect(result.ok).toBe(true);
    expect(mockPatch).toHaveBeenCalledWith(
      1,
      { label: 'New label', pr_description: 'Body' },
      INTERNAL_PATCH_PARAMS
    );
  });

  it('patches base_branch', async () => {
    const { tools, mockPatch } = await buildServer();
    const result = parseResult(
      await callTool(tools, 'UpdateSession', {
        base_branch: 'develop',
      })
    );
    expect(result.ok).toBe(true);
    expect(mockPatch).toHaveBeenCalledWith(1, { base_branch: 'develop' }, INTERNAL_PATCH_PARAMS);
  });
});

describe('ListProjectCommands', () => {
  it('returns ok: true with empty commands and a message when config is missing', async () => {
    loadBaguetteConfig.mockResolvedValue(null);
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'ListProjectCommands'));
    expect(result.ok).toBe(true);
    expect(result.commands).toEqual([]);
    expect(result.message).toMatch(/ConfigRepoPrompt/);
  });

  it('returns ok: false when config has a parse error', async () => {
    loadBaguetteConfig.mockResolvedValue({ error: 'Failed to parse YAML' });
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'ListProjectCommands'));
    expect(result.ok).toBe(false);
  });

  it('filters entries missing label or run; returns only valid commands', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: {
        commands: [
          { label: 'Run tests', run: 'npm test' },
          { label: 'Build', run: 'npm run build' },
          { label: 'no-run-field' },
          { run: 'no-label-field' },
          null,
        ],
      },
    });
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'ListProjectCommands'));
    expect(result.ok).toBe(true);
    expect(result.commands).toEqual([
      { label: 'Run tests', run: 'npm test' },
      { label: 'Build', run: 'npm run build' },
    ]);
  });

  it('returns empty commands array when config has no commands', async () => {
    loadBaguetteConfig.mockResolvedValue({ session: {} });
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'ListProjectCommands'));
    expect(result.ok).toBe(true);
    expect(result.commands).toEqual([]);
  });
});

describe('RunTask', () => {
  it('returns ok: false when config is missing', async () => {
    loadBaguetteConfig.mockResolvedValue(null);
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'RunTask', { label: 'Run tests' }));
    expect(result.ok).toBe(false);
  });

  it('returns ok: false when label is not found', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Build', run: 'npm run build' }] },
    });
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'RunTask', { label: 'Unknown' }));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Unknown/);
  });

  it('returns ok: false when config has a parse error', async () => {
    loadBaguetteConfig.mockResolvedValue({ error: 'bad YAML' });
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'RunTask', { label: 'Run tests' }));
    expect(result.ok).toBe(false);
  });

  it('detach: true — creates task and returns taskId immediately', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const { tools, mockCreate } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0, stdout: 'all tests passed\n' }) }
    );
    const result = parseResult(
      await callTool(tools, 'RunTask', { label: 'Run tests', detach: true })
    );
    expect(result.ok).toBe(true);
    expect(result.taskId).toBe(99);
    expect(result.label).toBe('Run tests');
    expect(result.status).toBe('waiting');
    expect(result.exitCode).toBeUndefined();
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ task_key: 'Run tests' }),
      expect.anything()
    );
  });

  it('detach: true — does not pass onLog/onExit callbacks', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const { tools, mockCreate } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0 }) }
    );
    await callTool(tools, 'RunTask', { label: 'Run tests', detach: true });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.not.objectContaining({ onLog: expect.anything(), onExit: expect.anything() }),
      expect.anything()
    );
  });

  it('inline (default) — waits for exit and returns stdout on exit 0', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const { tools, mockCreate } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0, stdout: 'all tests passed\n' }) }
    );
    const result = parseResult(await callTool(tools, 'RunTask', { label: 'Run tests' }));
    expect(result.ok).toBe(true);
    expect(result.taskId).toBe(99);
    expect(result.label).toBe('Run tests');
    expect(result.exitCode).toBe(0);
    expect(result.stdoutLines).toEqual(['all tests passed']);
    expect(result.stderrLines).toEqual([]);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ task_key: 'Run tests' }),
      expect.anything()
    );
  });

  it('inline (default) — returns stdout and stderr when command exits non-zero', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const { tools } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 1, stderr: 'Test failed\n' }) }
    );
    const result = parseResult(await callTool(tools, 'RunTask', { label: 'Run tests' }));
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(1);
    expect(result.stderrLines).toEqual(['Test failed']);
  });

  it('inline (default) — returns full stdout as lines without truncation', async () => {
    const huge = `${'x'.repeat(90_000)}\nLAST_LINE\n`;
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const { tools } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0, stdout: huge }) }
    );
    const result = parseResult(await callTool(tools, 'RunTask', { label: 'Run tests' }));
    expect(result.ok).toBe(true);
    const joined = result.stdoutLines.join('\n');
    expect(joined).toBe(huge.replace(/\n$/, ''));
    expect(joined).toContain('LAST_LINE');
    expect(joined.length).toBeGreaterThan(90_000);
  });

  it('inline (default) — times out after the await cap but the task keeps running (virtual detach)', async () => {
    vi.useFakeTimers();
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const tasksCreate = vi
      .fn()
      .mockImplementation(() => Promise.resolve({ id: 99, label: 'Run tests', status: 'running' }));
    const { tools } = await buildServer({}, { tasksCreate });
    const promise = callTool(tools, 'RunTask', { label: 'Run tests' });
    await vi.advanceTimersByTimeAsync(1_800_000);
    const result = parseResult(await promise);
    vi.useRealTimers();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Timed out after 30 minutes/);
    expect(result.error).toMatch(/task 99/);
    expect(result.error).toMatch(/not cancelled/);
    expect(result.error).toMatch(/AwaitDetachedTask/);
    expect(tasksCreate).toHaveBeenCalledWith(
      expect.objectContaining({ task_key: 'Run tests' }),
      expect.anything()
    );
  });

  // The tool names the task and forwards args; the tasks service resolves the `run` script
  // from .baguette.yaml and appends the args to it (see appendTaskArgs).
  it('forwards a single file path arg to the tasks service', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'vitest run' }] },
    });
    const { tools, mockCreate } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0 }) }
    );
    await callTool(tools, 'RunTask', { label: 'Run tests', args: ['src/foo.test.js'] });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ task_key: 'Run tests', args: ['src/foo.test.js'] }),
      expect.anything()
    );
  });

  it('forwards multiple args (e.g. --reporter flag with value)', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'vitest run' }] },
    });
    const { tools, mockCreate } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0 }) }
    );
    await callTool(tools, 'RunTask', {
      label: 'Run tests',
      args: ['--reporter', 'verbose', 'src/foo.test.js'],
    });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        task_key: 'Run tests',
        args: ['--reporter', 'verbose', 'src/foo.test.js'],
      }),
      expect.anything()
    );
  });

  it('never sends a command — the task is named, not spelled out', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const { tools, mockCreate } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0 }) }
    );
    await callTool(tools, 'RunTask', { label: 'Run tests' });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ task_key: 'Run tests', args: [] }),
      expect.anything()
    );
    expect(mockCreate).toHaveBeenCalledWith(
      expect.not.objectContaining({ command: expect.anything() }),
      expect.anything()
    );
  });

  it('passes extra_env to task create when env is provided', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const { tools, mockCreate } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0 }) }
    );
    await callTool(tools, 'RunTask', {
      label: 'Run tests',
      env: { MY_VAR: 'hello', ANOTHER: 'world' },
    });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ extra_env: { MY_VAR: 'hello', ANOTHER: 'world' } }),
      expect.anything()
    );
  });

  it('does not include extra_env when env is omitted', async () => {
    loadBaguetteConfig.mockResolvedValue({
      session: { commands: [{ label: 'Run tests', run: 'npm test' }] },
    });
    const { tools, mockCreate } = await buildServer(
      {},
      { tasksCreate: makeTaskCreate({ exitCode: 0 }) }
    );
    await callTool(tools, 'RunTask', { label: 'Run tests' });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.not.objectContaining({ extra_env: expect.anything() }),
      expect.anything()
    );
  });
});

describe('AwaitDetachedTask', () => {
  it('returns ok: false when task is not found', async () => {
    const { tools } = await buildServer({}, { tasksGetTask: vi.fn().mockReturnValue(null) });
    const result = parseResult(await callTool(tools, 'AwaitDetachedTask', { taskId: 42 }));
    expect(result.ok).toBe(false);
  });

  it('returns ok: false when task belongs to another session', async () => {
    const task = makeAwaitableTask({ session_id: 999 });
    const { tools } = await buildServer({}, { tasksGetTask: vi.fn().mockReturnValue(task) });
    const result = parseResult(await callTool(tools, 'AwaitDetachedTask', { taskId: 42 }));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/does not belong/);
  });

  it('waits for exit and returns stdout/stderr lines', async () => {
    const task = makeAwaitableTask({
      stdout: 'all tests passed\n',
      stderr: 'warn\n',
      exitCode: 0,
    });
    const { tools } = await buildServer({}, { tasksGetTask: vi.fn().mockReturnValue(task) });
    const result = parseResult(await callTool(tools, 'AwaitDetachedTask', { taskId: 42 }));
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.stdoutLines).toEqual(['all tests passed']);
    expect(result.stderrLines).toEqual(['warn']);
  });

  it('resolves immediately when task already exited', async () => {
    const task = makeAwaitableTask({
      stdout: 'done\n',
      exitCode: 2,
      alreadyExited: true,
    });
    const { tools } = await buildServer({}, { tasksGetTask: vi.fn().mockReturnValue(task) });
    const result = parseResult(await callTool(tools, 'AwaitDetachedTask', { taskId: 42 }));
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(2);
    expect(result.stdoutLines).toEqual(['done']);
  });

  it('returns ok: false when the task does not exit before the await timeout', async () => {
    vi.useFakeTimers();
    const task = {
      id: 42,
      session_id: 1,
      label: 'Run tests',
      onLog() {
        return () => {};
      },
      onExit() {
        return () => {};
      },
    };
    const { tools } = await buildServer({}, { tasksGetTask: vi.fn().mockReturnValue(task) });
    const promise = callTool(tools, 'AwaitDetachedTask', { taskId: 42 });
    await vi.advanceTimersByTimeAsync(1_800_000);
    const result = parseResult(await promise);
    vi.useRealTimers();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not cancelled/);
    expect(result.error).toMatch(/KillTask/);
  });
});

describe('PrComments', () => {
  it('returns ok: false when no PR', async () => {
    const { tools } = await buildServer({ pr_number: null });
    const result = parseResult(await callTool(tools, 'PrComments'));
    expect(result.ok).toBe(false);
  });

  it('calls getPRComments and returns result', async () => {
    getPRComments.mockResolvedValue({ issueComments: [], reviewComments: [] });
    const { tools } = await buildServer({ pr_number: 42 });
    const result = parseResult(await callTool(tools, 'PrComments'));
    expect(result.ok).toBe(true);
    expect(getPRComments).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42);
  });
});

describe('EditPrComment', () => {
  describe('availability', () => {
    const toolNames = async (...args) => (await buildServer(...args)).tools.map((t) => t.name);

    it('is offered for GitHub repos with a token', async () => {
      expect(await toolNames()).toContain('EditPrComment');
    });

    it('is omitted without a GitHub token', async () => {
      getGithubToken.mockReturnValue(null);
      const names = await toolNames(
        {},
        {
          userRow: { id: 1 },
          repoOverrides: { access_mode: 'github', origin: 'https://github.com/acme/app.git' },
        }
      );
      getGithubToken.mockReturnValue('ghtoken');
      expect(names).not.toContain('EditPrComment');
    });

    it('is omitted for local repos', async () => {
      const names = await toolNames({}, { repoOverrides: { access_mode: 'local', origin: null } });
      expect(names).not.toContain('EditPrComment');
    });

    it('is omitted for global sessions', async () => {
      const names = await toolNames({ is_global: true, repo_full_name: '', repo_id: null });
      expect(names).not.toContain('EditPrComment');
    });

    it('is omitted for subagent turns', async () => {
      const names = await toolNames({}, {}, { agent: { agent_type: 'subagent' } });
      expect(names).not.toContain('EditPrComment');
    });
  });

  it('returns ok: false when no PR', async () => {
    const { tools } = await buildServer({ pr_number: null });
    const result = parseResult(
      await callTool(tools, 'EditPrComment', { commentId: 5, commentType: 'issue', body: 'x' })
    );
    expect(result.ok).toBe(false);
    expect(editPRComment).not.toHaveBeenCalled();
  });

  it('edits the comment with the session header', async () => {
    editPRComment.mockResolvedValue({ id: 5, url: 'u', body: 'b' });
    const { tools } = await buildServer({ pr_number: 42 });
    const result = parseResult(
      await callTool(tools, 'EditPrComment', { commentId: 5, commentType: 'review', body: 'Fixed' })
    );
    expect(result.ok).toBe(true);
    expect(editPRComment).toHaveBeenCalledWith(
      'ghtoken',
      'owner/repo',
      5,
      'review',
      `${SESSION_HEADER}Fixed`
    );
  });

  it('returns the error when GitHub or the guard rejects the edit', async () => {
    editPRComment.mockRejectedValue(
      new Error('Only comments posted by the authenticated user can be edited.')
    );
    const { tools } = await buildServer({ pr_number: 42 });
    const result = parseResult(
      await callTool(tools, 'EditPrComment', { commentId: 5, commentType: 'issue', body: 'x' })
    );
    expect(result.ok).toBe(false);
  });
});

describe('PrComment', () => {
  it('returns ok: false when no PR', async () => {
    const { tools } = await buildServer({ pr_number: null });
    const result = parseResult(await callTool(tools, 'PrComment', { body: 'hello' }));
    expect(result.ok).toBe(false);
  });

  it('posts general comment via createPRComment when no path/line', async () => {
    createPRComment.mockResolvedValue({ id: 1 });
    const { tools } = await buildServer({ pr_number: 42 });
    const result = parseResult(await callTool(tools, 'PrComment', { body: 'Looks good!' }));
    expect(result.ok).toBe(true);
    expect(createPRComment).toHaveBeenCalledWith(
      'ghtoken',
      'owner/repo',
      42,
      `${SESSION_HEADER}Looks good!`
    );
    expect(createPRLineComment).not.toHaveBeenCalled();
  });

  it('posts inline comment via createPRLineComment when path and line are provided', async () => {
    execFile.mockImplementationOnce((_cmd, _args, _opts, cb) =>
      cb(null, { stdout: 'abc1234\n', stderr: '' })
    );
    createPRLineComment.mockResolvedValue({ id: 2 });
    const { tools } = await buildServer({ pr_number: 42 });
    const result = parseResult(
      await callTool(tools, 'PrComment', { body: 'Issue here', path: 'src/foo.js', line: 10 })
    );
    expect(result.ok).toBe(true);
    expect(createPRLineComment).toHaveBeenCalledWith('ghtoken', 'owner/repo', 42, {
      body: `${SESSION_HEADER}Issue here`,
      path: 'src/foo.js',
      line: 10,
      commitId: 'abc1234',
      side: undefined,
    });
  });

  it('passes explicit side to createPRLineComment', async () => {
    execFile.mockImplementationOnce((_cmd, _args, _opts, cb) =>
      cb(null, { stdout: 'abc1234\n', stderr: '' })
    );
    createPRLineComment.mockResolvedValue({ id: 3 });
    const { tools } = await buildServer({ pr_number: 42 });
    await callTool(tools, 'PrComment', {
      body: 'Deleted line',
      path: 'src/foo.js',
      line: 5,
      side: 'LEFT',
    });
    expect(createPRLineComment).toHaveBeenCalledWith(
      'ghtoken',
      'owner/repo',
      42,
      expect.objectContaining({ side: 'LEFT' })
    );
  });
});

describe('PrReview', () => {
  it('returns ok: false when no PR', async () => {
    const { tools } = await buildServer({ pr_number: null });
    const result = parseResult(
      await callTool(tools, 'PrReview', { event: 'approve', body: 'LGTM' })
    );
    expect(result.ok).toBe(false);
  });

  it('maps approve → APPROVE and calls createPRReview', async () => {
    createPRReview.mockResolvedValue({ id: 1 });
    const { tools } = await buildServer({ pr_number: 42 });
    const result = parseResult(
      await callTool(tools, 'PrReview', { event: 'approve', body: 'LGTM' })
    );
    expect(result.ok).toBe(true);
    expect(createPRReview).toHaveBeenCalledWith(
      'ghtoken',
      'owner/repo',
      42,
      'APPROVE',
      `${SESSION_HEADER}LGTM`,
      [],
      null
    );
  });

  it('maps request-changes → REQUEST_CHANGES', async () => {
    createPRReview.mockResolvedValue({ id: 2 });
    const { tools } = await buildServer({ pr_number: 42 });
    await callTool(tools, 'PrReview', { event: 'request-changes', body: 'Fix this' });
    expect(createPRReview).toHaveBeenCalledWith(
      'ghtoken',
      'owner/repo',
      42,
      'REQUEST_CHANGES',
      `${SESSION_HEADER}Fix this`,
      [],
      null
    );
  });

  it('passes inline comments and commitId when comments are provided', async () => {
    execFile.mockImplementationOnce((_cmd, _args, _opts, cb) =>
      cb(null, { stdout: 'abc1234\n', stderr: '' })
    );
    createPRReview.mockResolvedValue({ id: 3 });
    const { tools } = await buildServer({ pr_number: 42 });
    const comments = [{ body: 'Fix this', path: 'src/foo.js', line: 10 }];
    const result = parseResult(
      await callTool(tools, 'PrReview', { event: 'comment', body: 'Has issues', comments })
    );
    expect(result.ok).toBe(true);
    expect(createPRReview).toHaveBeenCalledWith(
      'ghtoken',
      'owner/repo',
      42,
      'COMMENT',
      `${SESSION_HEADER}Has issues`,
      [{ ...comments[0], body: `${SESSION_HEADER}Fix this` }],
      'abc1234'
    );
  });
});

describe('PrWorkflows', () => {
  it('returns empty runs and message when no branch', async () => {
    const { tools } = await buildServer({ remote_branch: null, local_branch: null });
    const result = parseResult(await callTool(tools, 'PrWorkflows'));
    expect(result.ok).toBe(true);
    expect(result.runs).toEqual([]);
    expect(result.checks).toEqual([]);
    expect(result.head_sha).toBeNull();
    expect(typeof result.message).toBe('string');
  });

  it('calls getPRWorkflows with remote_branch and pr_number', async () => {
    getPRWorkflows.mockResolvedValue({
      runs: [{ id: 1, status: 'completed', jobs: [] }],
      checks: [{ name: 'rspec', conclusion: 'success', required: true, app: 'GitHub Actions' }],
      head_sha: 'abc',
    });
    const { tools } = await buildServer({ remote_branch: 'feat/branch', pr_number: 42 });
    const result = parseResult(await callTool(tools, 'PrWorkflows'));
    expect(result.ok).toBe(true);
    expect(getPRWorkflows).toHaveBeenCalledWith('ghtoken', 'owner/repo', 'feat/branch', {
      prNumber: 42,
      conclusion: undefined,
      status: undefined,
      waitForCompletion: false,
      waitForRunId: undefined,
      waitTimeoutSeconds: undefined,
      perPage: undefined,
    });
    expect(result.runs).toHaveLength(1);
    expect(result.checks).toHaveLength(1);
    expect(result.head_sha).toBe('abc');
  });

  it('falls back to local_branch when remote_branch is null', async () => {
    getPRWorkflows.mockResolvedValue({ runs: [], checks: [], head_sha: null });
    const { tools } = await buildServer({ remote_branch: null, local_branch: 'created-branch' });
    await callTool(tools, 'PrWorkflows');
    expect(getPRWorkflows).toHaveBeenCalledWith('ghtoken', 'owner/repo', 'created-branch', {
      prNumber: undefined,
      conclusion: undefined,
      status: undefined,
      waitForCompletion: false,
      waitForRunId: undefined,
      waitTimeoutSeconds: undefined,
      perPage: undefined,
    });
  });

  it('accepts the startup_failure conclusion filter', async () => {
    getPRWorkflows.mockResolvedValue({ runs: [], checks: [], head_sha: null });
    const { tools } = await buildServer({ remote_branch: 'feat/branch', pr_number: 42 });
    const result = parseResult(
      await callTool(tools, 'PrWorkflows', { conclusion: 'startup_failure' })
    );
    expect(result.ok).toBe(true);
    expect(getPRWorkflows).toHaveBeenCalledWith('ghtoken', 'owner/repo', 'feat/branch', {
      prNumber: 42,
      conclusion: 'startup_failure',
      status: undefined,
      waitForCompletion: false,
      waitForRunId: undefined,
      waitTimeoutSeconds: undefined,
      perPage: undefined,
    });
  });
});

describe('PrWorkflowLogs', () => {
  it('calls getPRWorkflowLogs with runId and byte range', async () => {
    getPRWorkflowLogs.mockResolvedValue({ logs: 'build failed\n', totalBytes: 5000 });
    const { tools } = await buildServer();
    const result = parseResult(
      await callTool(tools, 'PrWorkflowLogs', { runId: '12345', startByte: 0, endByte: 8000 })
    );
    expect(result.ok).toBe(true);
    expect(getPRWorkflowLogs).toHaveBeenCalledWith('ghtoken', 'owner/repo', '12345', {
      startByte: 0,
      endByte: 8000,
      jobId: undefined,
      jobName: undefined,
      allJobs: undefined,
    });
  });

  it('passes negative startByte for suffix byte ranges', async () => {
    getPRWorkflowLogs.mockResolvedValue({ jobs: [] });
    const { tools } = await buildServer();
    await callTool(tools, 'PrWorkflowLogs', { runId: '12345', startByte: -10 });
    expect(getPRWorkflowLogs).toHaveBeenCalledWith('ghtoken', 'owner/repo', '12345', {
      startByte: -10,
      endByte: undefined,
      jobId: undefined,
      jobName: undefined,
      allJobs: undefined,
    });
  });

  it('passes undefined byte range when not specified', async () => {
    getPRWorkflowLogs.mockResolvedValue({ logs: '', totalBytes: 0 });
    const { tools } = await buildServer();
    await callTool(tools, 'PrWorkflowLogs', { runId: '99' });
    expect(getPRWorkflowLogs).toHaveBeenCalledWith('ghtoken', 'owner/repo', '99', {
      startByte: undefined,
      endByte: undefined,
      jobId: undefined,
      jobName: undefined,
      allJobs: undefined,
    });
  });
});

describe('ReadTaskOutput', () => {
  function makeLogTask(logText) {
    return {
      id: 42,
      session_id: DEFAULT_SESSION.id,
      getLogs: () => logText,
    };
  }

  it('returns the last 10 bytes when startByte is -10 and endByte is -1', async () => {
    const suffix = '0123456789';
    const text = `${'a'.repeat(90)}${suffix}`;
    const { tools } = await buildServer(
      {},
      { tasksGetTask: vi.fn().mockReturnValue(makeLogTask(text)) }
    );
    const result = parseResult(
      await callTool(tools, 'ReadTaskOutput', { taskId: 42, startByte: -10, endByte: -1 })
    );
    expect(result.ok).toBe(true);
    expect(result.log).toBe(suffix);
  });

  it('rejects negative startByte with non-negative endByte', async () => {
    const { tools } = await buildServer(
      {},
      { tasksGetTask: vi.fn().mockReturnValue(makeLogTask('hello')) }
    );
    const result = parseResult(
      await callTool(tools, 'ReadTaskOutput', { taskId: 42, startByte: -1, endByte: 0 })
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/negative startByte/i);
  });

  it('returns ok: false when task belongs to another session', async () => {
    const { tools } = await buildServer(
      {},
      {
        tasksGetTask: vi.fn().mockReturnValue({
          id: 42,
          session_id: 999,
          getLogs: () => 'x\n',
        }),
      }
    );
    const result = parseResult(await callTool(tools, 'ReadTaskOutput', { taskId: 42 }));
    expect(result.ok).toBe(false);
  });

  it('reads logs for another owned session when session_id is set', async () => {
    const logTask = {
      id: 7,
      session_id: 99,
      task_key: 'run-tests',
      getLogs: () => 'failed assertion\n',
    };
    const { tools } = await buildServer(
      {},
      {
        tasksFindLatestTaskByTaskKey: vi.fn().mockReturnValue(logTask),
      }
    );
    const result = parseResult(
      await callTool(tools, 'ReadTaskOutput', {
        session_id: 99,
        task_key: 'run-tests',
        startByte: 0,
      })
    );
    expect(result.ok).toBe(true);
    expect(result.session_id).toBe(99);
    expect(result.log).toContain('failed assertion');
  });
});

describe('ConfigRepoPrompt', () => {
  it('calls loadPrompt and returns combined prompt text', async () => {
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'ConfigRepoPrompt'));
    expect(result.ok).toBe(true);
    expect(typeof result.prompt).toBe('string');
    expect(result.prompt.length).toBeGreaterThan(0);
  });
});

describe('TaskStatus', () => {
  it('returns ok: false when task not found', async () => {
    const { tools } = await buildServer();
    const result = parseResult(await callTool(tools, 'TaskStatus', { taskId: 999 }));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/999/);
  });

  it('returns ok: false when task belongs to a different session', async () => {
    const task = {
      id: 5,
      session_id: 999,
      label: 'Run tests',
      status: 'running',
      exit_code: null,
      ports: {},
    };
    const { tools } = await buildServer({}, { tasksGetTask: vi.fn().mockReturnValue(task) });
    const result = parseResult(await callTool(tools, 'TaskStatus', { taskId: 5 }));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/does not belong/);
  });

  it('returns status and empty ports when task has no ports', async () => {
    const task = {
      id: 7,
      session_id: DEFAULT_SESSION.id,
      label: 'Run tests',
      status: 'exited',
      exit_code: 0,
      ports: {},
    };
    const { tools } = await buildServer({}, { tasksGetTask: vi.fn().mockReturnValue(task) });
    const result = parseResult(await callTool(tools, 'TaskStatus', { taskId: 7 }));
    expect(result.ok).toBe(true);
    expect(result.taskId).toBe(7);
    expect(result.status).toBe('exited');
    expect(result.exit_code).toBe(0);
    expect(result.ports).toEqual({});
    expect(isPortListening).not.toHaveBeenCalled();
  });

  it('checks each port and returns listening status', async () => {
    isPortListening.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const task = {
      id: 8,
      session_id: DEFAULT_SESSION.id,
      label: 'Dev server',
      status: 'running',
      exit_code: null,
      ports: { PORT: 3001, API_PORT: 3002 },
    };
    const { tools } = await buildServer({}, { tasksGetTask: vi.fn().mockReturnValue(task) });
    const result = parseResult(await callTool(tools, 'TaskStatus', { taskId: 8 }));
    expect(result.ok).toBe(true);
    expect(result.status).toBe('running');
    expect(result.ports.PORT).toEqual({ port: 3001, listening: true });
    expect(result.ports.API_PORT).toEqual({ port: 3002, listening: false });
    expect(isPortListening).toHaveBeenCalledWith(3001);
    expect(isPortListening).toHaveBeenCalledWith(3002);
  });
});
