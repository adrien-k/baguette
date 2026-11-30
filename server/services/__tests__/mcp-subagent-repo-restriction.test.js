import { describe, it, expect, beforeEach, vi } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb, insertTestSession, testSessionAgentDefaults } from '../../test-utils/db.js';
import { registerSessionsService } from '../feathers/sessions.service.js';
import { createAccountContext } from '../mcp/lib/account-context.js';
import { createSessionAgentContext } from '../mcp/lib/session-agent-context.js';
import { createStartSubagentTool } from '../mcp/tools/start-subagent.js';
import { createWatchAgentTool } from '../mcp/tools/watch-agent.js';
import { createStopAgentTool } from '../mcp/tools/stop-agent.js';
import { createListAgentsTool } from '../mcp/tools/list-agents.js';
import { createReadTaskOutputTool } from '../mcp/tools/read-task-output.js';

vi.mock('../baguette-config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadBaguetteConfig: vi.fn().mockResolvedValue(null),
  };
});

const db = createTestDb();

function parseResult(result) {
  return JSON.parse(result.content[0].text);
}

describe('MCP subagent and task-output tools — integration allowed_repo_ids restriction', () => {
  let app;
  let user;
  let callerSession;
  let allowedSessionId;
  let disallowedSessionId;
  let otherGlobalSessionId;
  let allowedSubagentId;
  let disallowedSubagentId;
  let otherGlobalSubagentId;
  let agentsMock;
  let tasksMock;

  beforeEach(async () => {
    const [userId] = await db('users').insert({
      github_id: 501,
      username: 'restricted-owner',
      status: 'approved',
    });
    user = await db('users').where({ id: userId }).first();

    const [allowedRepoId] = await db('repos').insert({
      full_name: 'acme/allowed',
      repo_path: '/tmp/allowed',
    });
    const [disallowedRepoId] = await db('repos').insert({
      full_name: 'acme/secret',
      repo_path: '/tmp/secret',
    });
    await db('user_repos').insert([
      { user_id: userId, repo_id: allowedRepoId },
      { user_id: userId, repo_id: disallowedRepoId },
    ]);

    const [integrationId] = await db('integrations').insert({
      type: 'telegram',
      name: 'Scoped Bot',
      token_encrypted: 'encrypted-test-token',
      enabled: 1,
      config_json: JSON.stringify({}),
    });
    await db('user_telegram_settings').insert({
      user_id: userId,
      allowed_repo_ids_json: JSON.stringify([allowedRepoId]),
    });

    const callerSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: 1,
      repo_id: null,
      repo_full_name: '',
      base_branch: '',
      short_id: 'call',
      label: 'Scoped Telegram Session',
      initial_prompt: 'Help me triage',
      status: 'running',
      integration_id: integrationId,
      ...testSessionAgentDefaults,
    });
    callerSession = await db('sessions').where({ id: callerSessionId }).first();

    allowedSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: 0,
      repo_id: allowedRepoId,
      repo_full_name: 'acme/allowed',
      base_branch: 'main',
      short_id: 'alwd',
      label: 'Allowed Repo Session',
      initial_prompt: 'Fix allowed repo',
      status: 'running',
      ...testSessionAgentDefaults,
    });

    disallowedSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: 0,
      repo_id: disallowedRepoId,
      repo_full_name: 'acme/secret',
      base_branch: 'main',
      short_id: 'scrt',
      label: 'Secret Repo Session',
      initial_prompt: 'Secret work',
      status: 'running',
      ...testSessionAgentDefaults,
    });

    otherGlobalSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: 1,
      repo_id: null,
      repo_full_name: '',
      base_branch: '',
      short_id: 'oglb',
      label: 'Unrelated Global Session',
      initial_prompt: 'Private global work',
      status: 'running',
      integration_id: null,
      ...testSessionAgentDefaults,
    });

    [allowedSubagentId] = await db('agents').insert({
      session_id: allowedSessionId,
      agent_type: 'subagent',
      ref: 2,
      name: 'Allowed Helper',
      status: 'running',
      is_primary: 0,
    });

    [disallowedSubagentId] = await db('agents').insert({
      session_id: disallowedSessionId,
      agent_type: 'subagent',
      ref: 2,
      name: 'Secret Helper',
      status: 'running',
      is_primary: 0,
    });

    [otherGlobalSubagentId] = await db('agents').insert({
      session_id: otherGlobalSessionId,
      agent_type: 'subagent',
      ref: 2,
      name: 'Global Helper',
      status: 'running',
      is_primary: 0,
    });

    agentsMock = {
      startSubagent: vi.fn().mockResolvedValue({ agent_id: 999, agent_ref: 3, status: 'running' }),
      awaitAgent: vi.fn().mockResolvedValue({ status: 'completed', last_message: 'done' }),
      stop: vi.fn().mockResolvedValue({ ok: true }),
      listAgents: vi.fn().mockResolvedValue({ agents: [{ id: allowedSubagentId }] }),
    };

    const tasksById = new Map([
      [
        101,
        {
          id: 101,
          session_id: allowedSessionId,
          task_key: 'build',
          getLogs: () => 'allowed log output',
        },
      ],
      [
        202,
        {
          id: 202,
          session_id: disallowedSessionId,
          task_key: 'secret-build',
          getLogs: () => 'secret log output',
        },
      ],
      [
        303,
        {
          id: 303,
          session_id: otherGlobalSessionId,
          task_key: 'global-task',
          getLogs: () => 'private global log output',
        },
      ],
    ]);

    tasksMock = {
      async find() {
        return [];
      },
      getTask: vi.fn((id) => tasksById.get(id) ?? null),
      findLatestTaskByTaskKey: vi.fn((sid, key) => {
        for (const task of tasksById.values()) {
          if (task.session_id === sid && task.task_key === key) return task;
        }
        return null;
      }),
    };

    app = feathers();
    app.set('db', db);
    app.use('users', {
      async get(id) {
        return db('users').where({ id }).first();
      },
    });
    registerSessionsService(app);
    app.use('agents', agentsMock, {
      methods: ['startSubagent', 'awaitAgent', 'stop', 'listAgents'],
    });
    app.use('tasks', tasksMock);
    await app.setup();
  });

  function makeAccountCtx() {
    return createAccountContext(user, app, { callerSession });
  }

  function makeSessionCtx() {
    return createSessionAgentContext(callerSession, app);
  }

  it('StartSubagent rejects disallowed repo and unrelated global sessions, allows permitted repo session', async () => {
    const tool = createStartSubagentTool(makeAccountCtx());

    const disallowed = parseResult(
      await tool.handler({
        session_id: disallowedSessionId,
        name: 'Probe',
        initial_prompt: 'Read secrets',
        attach: false,
      })
    );
    expect(disallowed).toEqual({ ok: false, error: 'Session not found' });

    const globalBlocked = parseResult(
      await tool.handler({
        session_id: otherGlobalSessionId,
        name: 'Probe',
        initial_prompt: 'Read private global',
        attach: false,
      })
    );
    expect(globalBlocked).toEqual({ ok: false, error: 'Session not found' });
    expect(agentsMock.startSubagent).not.toHaveBeenCalled();

    const allowed = parseResult(
      await tool.handler({
        session_id: allowedSessionId,
        name: 'Helper',
        initial_prompt: 'Run tests',
        attach: false,
      })
    );
    expect(allowed.ok).toBe(true);
    expect(agentsMock.startSubagent).toHaveBeenCalledTimes(1);
    expect(agentsMock.startSubagent).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: allowedSessionId, name: 'Helper' }),
      expect.anything()
    );
  });

  it('WatchAgent rejects disallowed repo and unrelated global sessions, allows permitted repo session', async () => {
    const tool = createWatchAgentTool(makeAccountCtx());

    const disallowed = parseResult(
      await tool.handler({
        session_id: disallowedSessionId,
        agent_id: disallowedSubagentId,
        sync: true,
        end_of_turn: true,
      })
    );
    expect(disallowed).toEqual({ ok: false, error: 'Session not found' });

    const globalBlocked = parseResult(
      await tool.handler({
        session_id: otherGlobalSessionId,
        agent_id: otherGlobalSubagentId,
        sync: true,
        end_of_turn: true,
      })
    );
    expect(globalBlocked).toEqual({ ok: false, error: 'Session not found' });

    await db('agents').where({ id: allowedSubagentId }).update({ status: 'completed' });
    const allowed = parseResult(
      await tool.handler({
        session_id: allowedSessionId,
        agent_id: allowedSubagentId,
        sync: true,
        end_of_turn: true,
      })
    );
    expect(allowed.ok).toBe(true);
    expect(allowed.status).toBe('completed');
  });

  it('StopAgent rejects disallowed repo and unrelated global sessions, allows permitted repo session', async () => {
    const tool = createStopAgentTool(makeAccountCtx());

    const disallowed = parseResult(
      await tool.handler({
        session_id: disallowedSessionId,
        agent_id: disallowedSubagentId,
      })
    );
    expect(disallowed).toEqual({ ok: false, error: 'Session not found' });

    const globalBlocked = parseResult(
      await tool.handler({
        session_id: otherGlobalSessionId,
        agent_id: otherGlobalSubagentId,
      })
    );
    expect(globalBlocked).toEqual({ ok: false, error: 'Session not found' });
    expect(agentsMock.stop).not.toHaveBeenCalled();

    const allowed = parseResult(
      await tool.handler({
        session_id: allowedSessionId,
        agent_id: allowedSubagentId,
      })
    );
    expect(allowed.ok).toBe(true);
    expect(allowed.stopped).toBe(true);
    expect(agentsMock.stop).toHaveBeenCalledTimes(1);
    expect(agentsMock.stop).toHaveBeenCalledWith(
      { agent_id: allowedSubagentId },
      expect.anything()
    );
  });

  it('ListAgents rejects disallowed repo and unrelated global sessions, allows permitted repo session', async () => {
    const tool = createListAgentsTool(makeAccountCtx());

    const disallowed = parseResult(await tool.handler({ session_id: disallowedSessionId }));
    expect(disallowed).toEqual({ ok: false, error: 'Session not found' });

    const globalBlocked = parseResult(await tool.handler({ session_id: otherGlobalSessionId }));
    expect(globalBlocked).toEqual({ ok: false, error: 'Session not found' });
    expect(agentsMock.listAgents).not.toHaveBeenCalled();

    const allowed = parseResult(await tool.handler({ session_id: allowedSessionId }));
    expect(allowed.ok).toBe(true);
    expect(agentsMock.listAgents).toHaveBeenCalledTimes(1);
    expect(agentsMock.listAgents).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: allowedSessionId }),
      expect.anything()
    );
  });

  it('ReadTaskOutput rejects disallowed repo and unrelated global sessions, allows permitted repo session', async () => {
    const tool = createReadTaskOutputTool(makeSessionCtx());

    const disallowed = parseResult(
      await tool.handler({ session_id: disallowedSessionId, taskId: 202 })
    );
    expect(disallowed).toEqual({ ok: false, error: 'Session not found' });

    const globalBlocked = parseResult(
      await tool.handler({ session_id: otherGlobalSessionId, taskId: 303 })
    );
    expect(globalBlocked).toEqual({ ok: false, error: 'Session not found' });
    expect(tasksMock.getTask).not.toHaveBeenCalled();

    const allowed = parseResult(await tool.handler({ session_id: allowedSessionId, taskId: 101 }));
    expect(allowed.ok).toBe(true);
    expect(allowed.log).toBe('allowed log output');
    expect(tasksMock.getTask).toHaveBeenCalledWith(101);
  });
});
