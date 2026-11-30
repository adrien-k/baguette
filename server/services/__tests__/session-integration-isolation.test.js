import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { feathers } from 'feathers';
import { REPOS_DIR, resolveDataDirRelativePath } from '../../config.js';
import { createTestDb, insertTestSession } from '../../test-utils/db.js';
import { ensureTestMockConfig } from '../../test-utils/agent-configs.js';
import { mountAgentConfigs } from '../../test-utils/agent-sdks.js';
import { registerAgentSdk } from '../../agent-sdks/registry.js';
import { registerSessionsService } from '../feathers/sessions.service.js';
import { registerAgentsService } from '../feathers/agents.service.js';
import { registerLoopsService } from '../feathers/loops.service.js';
import {
  integrationWorkspaceRelativePath,
  removeIntegrationSessionWorkspace,
  syncIntegrationSessionWorkspace,
} from '../integration-workspace.js';
import { createAccountContext } from '../mcp/lib/account-context.js';
import { createSessionAgentContext } from '../mcp/lib/session-agent-context.js';
import {
  parseAllowedRepoIds,
  resolveAllowedRepoIdsForSession,
  resolveAllowedReposForSession,
  isRepoAllowed,
  isSessionAccessibleUnderRepoRestriction,
} from '../mcp/lib/integration-repo-access.js';
import { createListReposTool } from '../mcp/tools/list-repos.js';
import { createListBranchesTool } from '../mcp/tools/list-branches.js';
import { createApprovedSession, createCreateSessionTool } from '../mcp/tools/create-session.js';
import { createSearchSessionsTool } from '../mcp/tools/search-sessions.js';
import { createGetSessionTool } from '../mcp/tools/get-session.js';
import { createGetSessionStatusTool } from '../mcp/tools/get-session-status.js';
import { createCreateAgentMessageTool } from '../mcp/tools/create-agent-message.js';
import { createGetAgentMessagesTool } from '../mcp/tools/get-agent-messages.js';
import { createWatchAgentTool } from '../mcp/tools/watch-agent.js';
import { createUnwatchSessionTool } from '../mcp/tools/unwatch-session.js';
import { createStopAgentTool } from '../mcp/tools/stop-agent.js';
import { createPrReadTool } from '../mcp/tools/pr-read.js';
import { createListRunningTasksTool } from '../mcp/tools/list-running-tasks.js';
import { createListIssuesTool } from '../mcp/tools/list-issues.js';
import { createReadIssueTool } from '../mcp/tools/read-issue.js';
import { createListLoopsTool } from '../mcp/tools/list-loops.js';
import { createGetLoopTool } from '../mcp/tools/get-loop.js';
import { createUpsertLoopTool } from '../mcp/tools/upsert-loop.js';
import { createDeleteLoopTool } from '../mcp/tools/delete-loop.js';
import { createCurrentSessionInfoMcpTool } from '../mcp/tools/current-session-info.js';

const db = createTestDb();

function parseToolResult(res) {
  return JSON.parse(res.content[0].text);
}

let shortIdSeq = 0;
function seedSession(overrides = {}) {
  shortIdSeq += 1;
  return insertTestSession(db, {
    short_id: `sid-${shortIdSeq}`,
    repo_full_name: '',
    base_branch: '',
    initial_prompt: 'Test prompt',
    ...overrides,
  });
}

async function createApp() {
  const app = feathers();
  app.set('db', db);
  app.use('users', {
    get: async (id) => db('users').where({ id }).first(),
  });
  app.use('messages', {
    create: vi.fn(async (data) => {
      const [id] = await db('session_messages').insert({
        session_id: data.session_id,
        agent_id: data.agent_id ?? null,
        type: data.type ?? 'user',
        subtype: data.subtype ?? null,
        message_json: data.message_json ?? '{}',
        agent_sdk: data.agent_sdk ?? 'mock',
        model: data.model ?? 'mock-standard',
      });
      return { id, ...data };
    }),
    on: vi.fn(),
  });
  app.use(
    'queued-messages',
    {
      schedule: vi.fn(async (data) => ({ id: 1, ...data })),
    },
    { methods: ['schedule'] }
  );
  app.use(
    'tasks',
    {
      find: async () => [],
      deleteSessionTasks: vi.fn(),
      listTasksForSession: vi.fn(() => []),
      filterTasks: vi.fn(() => []),
    },
    { methods: ['find'] }
  );
  app.use(
    'mock-agent',
    {
      stopSession: vi.fn().mockResolvedValue(undefined),
      stopTurn: vi.fn().mockResolvedValue(undefined),
      completeText: vi.fn().mockResolvedValue('Generated title'),
      handleMessageCreated: vi.fn().mockResolvedValue(undefined),
    },
    { methods: ['stopSession', 'stopTurn', 'completeText', 'handleMessageCreated'] }
  );
  app.use(
    'repos',
    {
      find: async (params) => {
        const userId = params?.user?.id;
        const rows = await db('repos')
          .join('user_repos', 'repos.id', 'user_repos.repo_id')
          .where('user_repos.user_id', userId)
          .whereNull('repos.deleted_at')
          .select('repos.id', 'repos.full_name', 'repos.default_branch', 'repos.stripped_name');
        return { data: rows };
      },
      branches: vi.fn(async () => ({ branches: ['main', 'dev'] })),
    },
    { methods: ['find', 'branches'] }
  );
  app.use(
    'agent-observers',
    {
      watch: vi.fn(async ({ session_id }) => ({ watching: true, session_id })),
      unwatch: vi.fn(async ({ session_id }) => ({ unwatched: true, session_id })),
    },
    { methods: ['watch', 'unwatch'] }
  );
  app.use('session-issues', {
    find: async () => [],
  });
  mountAgentConfigs(app, db);
  registerAgentSdk(app, { key: 'mock', label: 'Mock', servicePath: 'mock-agent' });
  registerAgentsService(app);
  registerSessionsService(app);
  registerLoopsService(app);
  await app.setup();
  return app;
}

describe('integration-repo-access unit helpers', () => {
  it('parses allowed_repo_ids accurately', () => {
    expect(parseAllowedRepoIds(null)).toBeNull();
    expect(parseAllowedRepoIds('')).toBeNull();
    expect(parseAllowedRepoIds('{}')).toBeNull();
    expect(parseAllowedRepoIds({ allowed_repo_ids: null })).toBeNull();
    expect(parseAllowedRepoIds('invalid-json')).toBeNull();

    const empty = parseAllowedRepoIds(JSON.stringify({ allowed_repo_ids: [] }));
    expect(empty).toBeInstanceOf(Set);
    expect(empty.size).toBe(0);

    const restricted = parseAllowedRepoIds(JSON.stringify({ allowed_repo_ids: [1, '2', -1, 0] }));
    expect([...restricted]).toEqual([1, 2]);
  });

  it('evaluates repo and session accessibility under restrictions', () => {
    const allowed = new Set([10]);
    const caller = { id: 100, is_global: 1, integration_id: 5 };

    expect(isRepoAllowed(null, 999)).toBe(true);
    expect(isRepoAllowed(allowed, 10)).toBe(true);
    expect(isRepoAllowed(allowed, '10')).toBe(true);
    expect(isRepoAllowed(allowed, 20)).toBe(false);
    expect(isRepoAllowed(allowed, null)).toBe(false);

    expect(isSessionAccessibleUnderRepoRestriction(null, { id: 1, repo_id: 20 }, caller)).toBe(
      true
    );
    expect(isSessionAccessibleUnderRepoRestriction(allowed, caller, caller)).toBe(true);
    expect(isSessionAccessibleUnderRepoRestriction(allowed, { id: 2, repo_id: 10 }, caller)).toBe(
      true
    );
    expect(isSessionAccessibleUnderRepoRestriction(allowed, { id: 3, repo_id: 20 }, caller)).toBe(
      false
    );
    expect(
      isSessionAccessibleUnderRepoRestriction(
        allowed,
        { id: 4, is_global: 1, integration_id: 5 },
        caller
      )
    ).toBe(true);
    expect(
      isSessionAccessibleUnderRepoRestriction(
        allowed,
        { id: 5, is_global: 1, integration_id: null },
        caller
      )
    ).toBe(false);
    expect(
      isSessionAccessibleUnderRepoRestriction(
        allowed,
        { id: 6, is_global: 1, integration_id: 6 },
        caller
      )
    ).toBe(false);
  });
});

describe('sessions.service integration relation and filter isolation', () => {
  let app;
  let aliceId;
  let bobId;
  let configId;
  let repoId;
  let integrationAId;
  let integrationBId;
  let bobIntegrationId;

  beforeEach(async () => {
    vi.stubEnv('ENABLE_MOCK_AGENT', 'true');
    app = await createApp();

    [aliceId] = await db('users').insert({ github_id: 101, username: 'alice', status: 'approved' });
    [bobId] = await db('users').insert({ github_id: 102, username: 'bob', status: 'approved' });
    configId = await ensureTestMockConfig(db, aliceId);

    [repoId] = await db('repos').insert({
      full_name: 'acme/app',
      stripped_name: 'acme-app',
      repo_path: 'repos/acme-app/main',
      default_branch: 'main',
    });
    await db('user_repos').insert({ user_id: aliceId, repo_id: repoId });

    [integrationAId] = await db('integrations').insert({
      type: 'telegram',
      name: 'Bot A',
      token_encrypted: 'enc-a',
      config_json: JSON.stringify({}),
    });
    [integrationBId] = await db('integrations').insert({
      type: 'telegram',
      name: 'Bot B',
      token_encrypted: 'enc-b',
      config_json: JSON.stringify({}),
    });
    [bobIntegrationId] = await db('integrations').insert({
      type: 'telegram',
      name: 'Bob Bot',
      token_encrypted: 'enc-bob',
      config_json: JSON.stringify({}),
    });
  });

  it('validates integration_id on create, forces is_global, and stringifies integration_context_json', async () => {
    const aliceParams = { user: { id: aliceId } };

    const created = await app.service('sessions').create(
      {
        integration_id: integrationAId,
        integration_context_json: { chat_id: '12345', message_thread_id: 9 },
        repo_full_name: 'acme/app',
        base_branch: 'main',
        initial_prompt: 'Hello from Telegram',
        agent_config_id: configId,
        agent_sdk: 'mock',
        model: 'mock-standard',
      },
      aliceParams
    );

    expect(created.integration_id).toBe(integrationAId);
    expect(Boolean(created.is_global)).toBe(true);
    expect(created.repo_id).toBeNull();
    expect(created.repo_full_name).toBe('');
    expect(created.integration_context_json).toBe(
      JSON.stringify({ chat_id: '12345', message_thread_id: 9 })
    );

    const createdWithString = await app.service('sessions').create(
      {
        integration_id: String(integrationAId),
        integration_context_json: '{"chat_id":"99"}',
        initial_prompt: 'Hello string',
        agent_config_id: configId,
        agent_sdk: 'mock',
        model: 'mock-standard',
      },
      aliceParams
    );
    expect(createdWithString.integration_id).toBe(integrationAId);
    expect(createdWithString.integration_context_json).toBe('{"chat_id":"99"}');

    // Global bots are usable by any authenticated user
    const createdWithOtherBot = await app.service('sessions').create(
      {
        integration_id: bobIntegrationId,
        initial_prompt: 'Use global bot',
        agent_config_id: configId,
        agent_sdk: 'mock',
        model: 'mock-standard',
      },
      aliceParams
    );
    expect(createdWithOtherBot.integration_id).toBe(bobIntegrationId);

    await expect(
      app.service('sessions').create(
        {
          integration_id: 999999,
          initial_prompt: 'Missing',
          agent_config_id: configId,
          agent_sdk: 'mock',
          model: 'mock-standard',
        },
        aliceParams
      )
    ).rejects.toThrow('Integration not found');

    await expect(
      app.service('sessions').create(
        {
          integration_id: 'not-a-number',
          initial_prompt: 'Bad id',
          agent_config_id: configId,
          agent_sdk: 'mock',
          model: 'mock-standard',
        },
        aliceParams
      )
    ).rejects.toThrow('Integration not found');
  });

  it('hides integration sessions from all_sessions, includes them in is_global, and filters by integration_id', async () => {
    const repoSessionId = await seedSession({
      user_id: aliceId,
      repo_id: repoId,
      repo_full_name: 'acme/app',
      base_branch: 'main',
      is_global: 0,
      label: 'Repo session',
    });
    const plainGlobalId = await seedSession({
      user_id: aliceId,
      is_global: 1,
      integration_id: null,
      label: 'Plain global',
    });
    const botASessionId = await seedSession({
      user_id: aliceId,
      is_global: 1,
      integration_id: integrationAId,
      label: 'Bot A session',
    });
    const botBSessionId = await seedSession({
      user_id: aliceId,
      is_global: 1,
      integration_id: integrationBId,
      label: 'Bot B session',
    });

    const params = { user: { id: aliceId } };

    // All sessions excludes integration sessions
    const allRes = await app.service('sessions').find({
      ...params,
      query: { all_sessions: true, include_archived: true, include_loop_runs: true },
    });
    const allIds = allRes.data.map((s) => s.id);
    expect(allIds).toContain(repoSessionId);
    expect(allIds).toContain(plainGlobalId);
    expect(allIds).not.toContain(botASessionId);
    expect(allIds).not.toContain(botBSessionId);

    // Global includes plain global and integration global sessions
    const globalRes = await app.service('sessions').find({
      ...params,
      query: { is_global: true, include_archived: true, include_loop_runs: true },
    });
    const globalIds = globalRes.data.map((s) => s.id);
    expect(globalIds).toContain(plainGlobalId);
    expect(globalIds).toContain(botASessionId);
    expect(globalIds).toContain(botBSessionId);
    expect(globalIds).not.toContain(repoSessionId);

    // Integration query returns only that integration's sessions (supports string coercion)
    const botARes = await app.service('sessions').find({
      ...params,
      query: {
        integration_id: String(integrationAId),
        include_archived: true,
        include_loop_runs: true,
      },
    });
    expect(botARes.data.map((s) => s.id)).toEqual([botASessionId]);

    const botBRes = await app.service('sessions').find({
      ...params,
      query: {
        integration_id: integrationBId,
        include_archived: true,
        include_loop_runs: true,
      },
    });
    expect(botBRes.data.map((s) => s.id)).toEqual([botBSessionId]);
  });

  it('returns shared integration sessions in Shared with me (list_scope=shared) and owner is_global while excluding them from owner all_sessions', async () => {
    const sharedIntegrationSessionId = await seedSession({
      user_id: aliceId,
      is_global: 1,
      integration_id: integrationAId,
      is_shared: 1,
      label: 'Shared Bot A session',
    });
    const privateIntegrationSessionId = await seedSession({
      user_id: aliceId,
      is_global: 1,
      integration_id: integrationAId,
      is_shared: 0,
      label: 'Private Bot A session',
    });

    const aliceParams = { user: { id: aliceId } };
    const bobParams = { user: { id: bobId } };

    // Bob's Shared with me includes Alice's shared integration session
    const bobSharedRes = await app.service('sessions').find({
      ...bobParams,
      query: {
        all_sessions: true,
        list_scope: 'shared',
        include_archived: true,
        include_loop_runs: true,
      },
    });
    const bobSharedIds = bobSharedRes.data.map((s) => s.id);
    expect(bobSharedIds).toContain(sharedIntegrationSessionId);
    expect(bobSharedIds).not.toContain(privateIntegrationSessionId);

    // Owner's All sessions and Global views still exclude the shared integration session
    const aliceAllRes = await app.service('sessions').find({
      ...aliceParams,
      query: {
        all_sessions: true,
        include_archived: true,
        include_loop_runs: true,
      },
    });
    expect(aliceAllRes.data.map((s) => s.id)).not.toContain(sharedIntegrationSessionId);

    const aliceGlobalRes = await app.service('sessions').find({
      ...aliceParams,
      query: {
        is_global: true,
        include_archived: true,
        include_loop_runs: true,
      },
    });
    expect(aliceGlobalRes.data.map((s) => s.id)).toContain(sharedIntegrationSessionId);
  });
});

describe('MCP integration-level repository restriction enforcement', () => {
  let app;
  let user;
  let configId;
  let allowedRepoId;
  let blockedRepoId;
  let restrictedIntegrationId;
  let unrestrictedIntegrationId;
  let restrictedCallerSession;
  let restrictedCallerAgent;
  let unrestrictedCallerSession;
  let allowedRepoSessionId;
  let blockedRepoSessionId;
  let plainGlobalSessionId;
  let sameIntegrationSessionId;
  let otherIntegrationSessionId;

  beforeEach(async () => {
    vi.stubEnv('ENABLE_MOCK_AGENT', 'true');
    app = await createApp();

    const [userId] = await db('users').insert({
      github_id: 201,
      username: 'mcp-user',
      status: 'approved',
      subagent_default_mode: 'any',
    });
    user = await db('users').where({ id: userId }).first();
    configId = await ensureTestMockConfig(db, userId);

    [allowedRepoId] = await db('repos').insert({
      full_name: 'acme/allowed',
      stripped_name: 'acme-allowed',
      repo_path: 'repos/acme-allowed/main',
      default_branch: 'main',
    });
    [blockedRepoId] = await db('repos').insert({
      full_name: 'acme/blocked',
      stripped_name: 'acme-blocked',
      repo_path: 'repos/acme-blocked/main',
      default_branch: 'main',
    });
    await db('user_repos').insert([
      { user_id: userId, repo_id: allowedRepoId },
      { user_id: userId, repo_id: blockedRepoId },
    ]);

    [restrictedIntegrationId] = await db('integrations').insert({
      type: 'telegram',
      name: 'Restricted Bot',
      token_encrypted: 'enc-r',
      config_json: JSON.stringify({}),
    });
    [unrestrictedIntegrationId] = await db('integrations').insert({
      type: 'telegram',
      name: 'Open Bot',
      token_encrypted: 'enc-u',
      config_json: JSON.stringify({}),
    });

    await db('user_telegram_settings').insert({
      user_id: userId,
      allowed_repo_ids_json: JSON.stringify([allowedRepoId]),
    });

    // Separate unrestricted user for testing open (null allowed_repo_ids) behavior
    const [openUserId] = await db('users').insert({
      github_id: 202,
      username: 'open-user',
      status: 'approved',
    });
    await db('user_repos').insert([
      { user_id: openUserId, repo_id: allowedRepoId },
      { user_id: openUserId, repo_id: blockedRepoId },
    ]);

    const restrictedCallerId = await seedSession({
      user_id: userId,
      is_global: 1,
      integration_id: restrictedIntegrationId,
      integration_context_json: JSON.stringify({ chat_id: '777', message_thread_id: 42 }),
      label: 'Restricted caller',
      session_path: 'repos',
    });
    restrictedCallerSession = await db('sessions').where({ id: restrictedCallerId }).first();
    restrictedCallerAgent = await db('agents')
      .where({ session_id: restrictedCallerId, is_primary: 1 })
      .first();

    const unrestrictedCallerId = await seedSession({
      user_id: openUserId,
      is_global: 1,
      integration_id: unrestrictedIntegrationId,
      integration_context_json: JSON.stringify({ chat_id: '888' }),
      label: 'Unrestricted caller',
      session_path: 'repos',
    });
    unrestrictedCallerSession = await db('sessions').where({ id: unrestrictedCallerId }).first();

    allowedRepoSessionId = await seedSession({
      user_id: userId,
      repo_id: allowedRepoId,
      repo_full_name: 'acme/allowed',
      base_branch: 'main',
      is_global: 0,
      label: 'Allowed repo work',
    });
    blockedRepoSessionId = await seedSession({
      user_id: userId,
      repo_id: blockedRepoId,
      repo_full_name: 'acme/blocked',
      base_branch: 'main',
      is_global: 0,
      label: 'Blocked repo work',
    });
    plainGlobalSessionId = await seedSession({
      user_id: userId,
      is_global: 1,
      integration_id: null,
      label: 'Plain global work',
    });
    sameIntegrationSessionId = await seedSession({
      user_id: userId,
      is_global: 1,
      integration_id: restrictedIntegrationId,
      label: 'Same integration sibling',
    });
    otherIntegrationSessionId = await seedSession({
      user_id: userId,
      is_global: 1,
      integration_id: unrestrictedIntegrationId,
      label: 'Other integration session',
    });
  });

  function restrictedCtx() {
    return createAccountContext(user, app, {
      callerSession: restrictedCallerSession,
      callerAgent: restrictedCallerAgent,
    });
  }

  function unrestrictedCtx() {
    return createAccountContext(user, app, {
      callerSession: unrestrictedCallerSession,
    });
  }

  it('resolves allowed repo ids and linked repo metadata from DB', async () => {
    const ids = await resolveAllowedRepoIdsForSession(db, restrictedCallerSession);
    expect([...ids]).toEqual([allowedRepoId]);

    const repos = await resolveAllowedReposForSession(db, restrictedCallerSession);
    expect(repos).toEqual([
      { id: allowedRepoId, full_name: 'acme/allowed', stripped_name: 'acme-allowed' },
    ]);

    expect(await resolveAllowedRepoIdsForSession(db, unrestrictedCallerSession)).toBeNull();
    expect(await resolveAllowedReposForSession(db, unrestrictedCallerSession)).toBeNull();
  });

  it('ListRepos filters to allowed_repo_ids for restricted integrations and returns all when unrestricted', async () => {
    const restrictedResult = parseToolResult(await createListReposTool(restrictedCtx()).handler());
    expect(restrictedResult.ok).toBe(true);
    expect(restrictedResult.repos.map((r) => r.id)).toEqual([allowedRepoId]);

    const openResult = parseToolResult(await createListReposTool(unrestrictedCtx()).handler());
    expect(openResult.ok).toBe(true);
    expect(openResult.repos.map((r) => r.id).sort()).toEqual([allowedRepoId, blockedRepoId].sort());
  });

  it('ListBranches permits allowed repo and rejects disallowed repo', async () => {
    const tool = createListBranchesTool(restrictedCtx());

    const okRes = parseToolResult(await tool.handler({ repo_id: allowedRepoId }));
    expect(okRes.ok).toBe(true);
    expect(okRes.branches).toEqual(['main', 'dev']);

    const failRes = parseToolResult(await tool.handler({ repo_id: blockedRepoId }));
    expect(failRes.ok).toBe(false);
  });

  it('CreateSession rejects disallowed repo and inherits integration_id on global child sessions', async () => {
    const tool = createCreateSessionTool(restrictedCtx());

    const blockedRes = parseToolResult(
      await tool.handler({
        repo_id: blockedRepoId,
        base_branch: 'main',
        initial_prompt: 'Try blocked repo',
        agent_config_id: configId,
        model: 'mock-standard',
      })
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error).toBe(
      `Repository ${blockedRepoId} is not allowed for this integration.`
    );

    const globalRes = parseToolResult(
      await tool.handler({
        is_global: true,
        initial_prompt: 'Spawn child global',
        agent_config_id: configId,
        model: 'mock-standard',
      })
    );
    expect(globalRes).toMatchObject({
      ok: true,
      approval_requested: true,
      integration_id: restrictedIntegrationId,
    });
    const { session: createdChild } = await createApprovedSession(app, {}, user, globalRes, {
      callerSession: restrictedCallerSession,
      callerAgentId: restrictedCallerAgent.id,
    });
    const childRow = await db('sessions').where({ id: createdChild.id }).first();
    expect(childRow.integration_id).toBe(restrictedIntegrationId);
    expect(Boolean(childRow.is_global)).toBe(true);
  }, 15000);

  it('SearchSessions restricts results to allowed repos + same integration and rejects disallowed repo_id', async () => {
    const tool = createSearchSessionsTool(restrictedCtx());

    const allVisible = parseToolResult(await tool.handler({}));
    expect(allVisible.ok).toBe(true);
    const visibleIds = allVisible.sessions.map((s) => s.id);
    expect(visibleIds).toContain(allowedRepoSessionId);
    expect(visibleIds).toContain(restrictedCallerSession.id);
    expect(visibleIds).toContain(sameIntegrationSessionId);
    expect(visibleIds).not.toContain(blockedRepoSessionId);
    expect(visibleIds).not.toContain(plainGlobalSessionId);
    expect(visibleIds).not.toContain(otherIntegrationSessionId);
    expect(allVisible.sessions.find((s) => s.id === sameIntegrationSessionId)?.integration_id).toBe(
      restrictedIntegrationId
    );

    const blockedFilter = parseToolResult(await tool.handler({ repo_id: blockedRepoId }));
    expect(blockedFilter.ok).toBe(false);
    expect(blockedFilter.error).toContain('not allowed for this integration');

    const allowedFilter = parseToolResult(await tool.handler({ repo_id: allowedRepoId }));
    expect(allowedFilter.ok).toBe(true);
    expect(allowedFilter.sessions.map((s) => s.id)).toEqual([allowedRepoSessionId]);
  });

  it('GetSession, GetSessionStatus, CreateSessionMessage, GetAgentMessages, GetSessionMessage, Watch/Unwatch, Stop, PrRead, ListRunningTasks, ListIssues, ReadIssue enforce repo restrictions', async () => {
    const ctx = restrictedCtx();

    // Insert a message and an issue in both allowed and blocked sessions
    const allowedBuilder = await db('agents')
      .where({ session_id: allowedRepoSessionId, is_primary: 1 })
      .first();
    const [allowedMsgId] = await db('session_messages').insert({
      session_id: allowedRepoSessionId,
      agent_id: allowedBuilder?.id ?? null,
      type: 'user',
      message_json: '{"text":"hi"}',
      agent_sdk: 'mock',
      model: 'mock-standard',
    });
    const blockedBuilder = await db('agents')
      .where({ session_id: blockedRepoSessionId, is_primary: 1 })
      .first();
    const [blockedMsgId] = await db('session_messages').insert({
      session_id: blockedRepoSessionId,
      agent_id: blockedBuilder?.id ?? null,
      type: 'user',
      message_json: '{"text":"secret"}',
      agent_sdk: 'mock',
      model: 'mock-standard',
    });

    // GetSession
    const getSessionTool = createGetSessionTool(ctx);
    expect(
      parseToolResult(await getSessionTool.handler({ session_id: allowedRepoSessionId })).ok
    ).toBe(true);
    expect(
      parseToolResult(await getSessionTool.handler({ session_id: sameIntegrationSessionId })).ok
    ).toBe(true);
    expect(
      parseToolResult(await getSessionTool.handler({ session_id: blockedRepoSessionId })).ok
    ).toBe(false);
    expect(
      parseToolResult(await getSessionTool.handler({ session_id: plainGlobalSessionId })).ok
    ).toBe(false);

    // GetSessionStatus
    const statusTool = createGetSessionStatusTool(ctx);
    expect(parseToolResult(await statusTool.handler({ session_id: allowedRepoSessionId })).ok).toBe(
      true
    );
    expect(parseToolResult(await statusTool.handler({ session_id: blockedRepoSessionId })).ok).toBe(
      false
    );
    expect(parseToolResult(await statusTool.handler({ session_id: plainGlobalSessionId })).ok).toBe(
      false
    );

    // CreateAgentMessage
    const msgTool = createCreateAgentMessageTool(ctx);
    expect(
      parseToolResult(await msgTool.handler({ session_id: allowedRepoSessionId, text: 'hello' })).ok
    ).toBe(true);
    expect(
      parseToolResult(await msgTool.handler({ session_id: blockedRepoSessionId, text: 'nope' })).ok
    ).toBe(false);
    expect(
      parseToolResult(await msgTool.handler({ session_id: plainGlobalSessionId, text: 'nope' })).ok
    ).toBe(false);

    // GetAgentMessages (list and single message via message_id)
    const agentMsgsTool = createGetAgentMessagesTool(ctx);
    expect(
      parseToolResult(await agentMsgsTool.handler({ session_id: allowedRepoSessionId })).ok
    ).toBe(true);
    expect(
      parseToolResult(await agentMsgsTool.handler({ session_id: blockedRepoSessionId })).ok
    ).toBe(false);

    expect(
      parseToolResult(
        await agentMsgsTool.handler({ session_id: allowedRepoSessionId, message_id: allowedMsgId })
      ).ok
    ).toBe(true);
    expect(
      parseToolResult(
        await agentMsgsTool.handler({ session_id: blockedRepoSessionId, message_id: blockedMsgId })
      ).ok
    ).toBe(false);

    // WatchAgent & UnwatchSession
    const watchTool = createWatchAgentTool(ctx);
    expect(parseToolResult(await watchTool.handler({ session_id: allowedRepoSessionId })).ok).toBe(
      true
    );
    expect(parseToolResult(await watchTool.handler({ session_id: blockedRepoSessionId })).ok).toBe(
      false
    );
    expect(parseToolResult(await watchTool.handler({ session_id: plainGlobalSessionId })).ok).toBe(
      false
    );

    const unwatchTool = createUnwatchSessionTool(ctx);
    expect(
      parseToolResult(await unwatchTool.handler({ session_id: allowedRepoSessionId })).ok
    ).toBe(true);
    expect(
      parseToolResult(await unwatchTool.handler({ session_id: blockedRepoSessionId })).ok
    ).toBe(false);

    // StopAgent
    const stopTool = createStopAgentTool(ctx);
    expect(parseToolResult(await stopTool.handler({ session_id: blockedRepoSessionId })).ok).toBe(
      false
    );

    // PrRead
    const prReadTool = createPrReadTool(ctx);
    expect(parseToolResult(await prReadTool.handler({ session_id: blockedRepoSessionId })).ok).toBe(
      false
    );

    // ListRunningTasks
    const tasksTool = createListRunningTasksTool(ctx);
    expect(parseToolResult(await tasksTool.handler({ session_id: allowedRepoSessionId })).ok).toBe(
      true
    );
    expect(parseToolResult(await tasksTool.handler({ session_id: blockedRepoSessionId })).ok).toBe(
      false
    );

    // ListIssues & ReadIssue
    const listIssuesTool = createListIssuesTool(ctx);
    expect(
      parseToolResult(await listIssuesTool.handler({ session_id: allowedRepoSessionId })).ok
    ).toBe(true);
    expect(
      parseToolResult(await listIssuesTool.handler({ session_id: blockedRepoSessionId })).ok
    ).toBe(false);

    const readIssueTool = createReadIssueTool(ctx);
    expect(
      parseToolResult(await readIssueTool.handler({ session_id: blockedRepoSessionId, ref: 1 })).ok
    ).toBe(false);
  });

  it('session-agent-context resolveReadTargetSession enforces integration allowed_repo_ids', async () => {
    const agentCtx = createSessionAgentContext(restrictedCallerSession, app);

    const okTarget = await agentCtx.resolveReadTargetSession(allowedRepoSessionId);
    expect(okTarget.error).toBeNull();
    expect(okTarget.session.id).toBe(allowedRepoSessionId);

    const blockedTarget = await agentCtx.resolveReadTargetSession(blockedRepoSessionId);
    expect(blockedTarget.session).toBeNull();
    expect(blockedTarget.error).toBe('Session not found');
  });

  it('Loop tools enforce allowed_repo_ids (ListLoops, GetLoop, CreateLoop, UpdateLoop, DeleteLoop)', async () => {
    const ctx = restrictedCtx();

    // Seed loops directly in DB for allowed repo, blocked repo, and global
    const [allowedLoopId] = await db('loops').insert({
      user_id: user.id,
      name: 'Allowed loop',
      repo_full_name: 'acme/allowed',
      base_branch: 'main',
      prompt: 'Check allowed',
      is_global: 0,
      schedule_type: 'manual',
      agent_config_id: configId,
      agent_sdk: 'mock',
      model: 'mock-standard',
    });
    const [blockedLoopId] = await db('loops').insert({
      user_id: user.id,
      name: 'Blocked loop',
      repo_full_name: 'acme/blocked',
      base_branch: 'main',
      prompt: 'Check blocked',
      is_global: 0,
      schedule_type: 'manual',
      agent_config_id: configId,
      agent_sdk: 'mock',
      model: 'mock-standard',
    });
    const [globalLoopId] = await db('loops').insert({
      user_id: user.id,
      name: 'Global loop',
      repo_full_name: '',
      base_branch: '',
      prompt: 'Check global',
      is_global: 1,
      schedule_type: 'manual',
      agent_config_id: configId,
      agent_sdk: 'mock',
      model: 'mock-standard',
    });

    // ListLoops returns only allowed repo loops
    const listRes = parseToolResult(await createListLoopsTool(ctx).handler({}));
    expect(listRes.ok).toBe(true);
    expect(listRes.loops.map((l) => l.id)).toEqual([allowedLoopId]);

    const listGlobalRes = parseToolResult(
      await createListLoopsTool(ctx).handler({ is_global: true })
    );
    expect(listGlobalRes.ok).toBe(true);
    expect(listGlobalRes.loops).toEqual([]);

    // GetLoop
    const getTool = createGetLoopTool(ctx);
    expect(parseToolResult(await getTool.handler({ loop_id: allowedLoopId })).ok).toBe(true);
    expect(parseToolResult(await getTool.handler({ loop_id: blockedLoopId })).ok).toBe(false);
    expect(parseToolResult(await getTool.handler({ loop_id: globalLoopId })).ok).toBe(false);

    // UpsertLoop (create)
    const upsertLoopTool = createUpsertLoopTool(ctx);
    expect(
      parseToolResult(
        await upsertLoopTool.handler({
          is_global: true,
          prompt: 'Global',
          schedule_type: 'manual',
          agent_config_id: configId,
          model: 'mock-standard',
        })
      ).ok
    ).toBe(false);
    expect(
      parseToolResult(
        await upsertLoopTool.handler({
          repo_full_name: 'acme/blocked',
          base_branch: 'main',
          prompt: 'Blocked',
          schedule_type: 'manual',
          agent_config_id: configId,
          model: 'mock-standard',
        })
      ).ok
    ).toBe(false);
    const createdLoopRes = parseToolResult(
      await upsertLoopTool.handler({
        repo_full_name: 'acme/allowed',
        base_branch: 'main',
        prompt: 'Allowed new',
        schedule_type: 'manual',
        agent_config_id: configId,
        model: 'mock-standard',
      })
    );
    expect(createdLoopRes).toMatchObject({ ok: true });
    expect(createdLoopRes.loop.repo_full_name).toBe('acme/allowed');

    // UpsertLoop (update)
    expect(
      parseToolResult(await upsertLoopTool.handler({ loop_id: allowedLoopId, name: 'Renamed' })).ok
    ).toBe(true);
    expect(
      parseToolResult(await upsertLoopTool.handler({ loop_id: allowedLoopId, is_global: true })).ok
    ).toBe(false);
    expect(
      parseToolResult(
        await upsertLoopTool.handler({ loop_id: allowedLoopId, repo_full_name: 'acme/blocked' })
      ).ok
    ).toBe(false);
    expect(
      parseToolResult(await upsertLoopTool.handler({ loop_id: blockedLoopId, name: 'Hack' })).ok
    ).toBe(false);
    expect(
      parseToolResult(await upsertLoopTool.handler({ loop_id: globalLoopId, name: 'Hack' })).ok
    ).toBe(false);

    // DeleteLoop
    const deleteTool = createDeleteLoopTool(ctx);
    expect(parseToolResult(await deleteTool.handler({ loop_id: blockedLoopId })).ok).toBe(false);
    expect(parseToolResult(await deleteTool.handler({ loop_id: globalLoopId })).ok).toBe(false);
    expect(parseToolResult(await deleteTool.handler({ loop_id: allowedLoopId })).ok).toBe(true);
  });

  it('CurrentSessionInfo includes integration metadata with allowed_repos and restricted working_directory_restrictions', async () => {
    const restrictedInfoTool = createCurrentSessionInfoMcpTool(
      createSessionAgentContext(restrictedCallerSession, app)
    );
    const restrictedPayload = parseToolResult(await restrictedInfoTool.handler());
    expect(restrictedPayload.ok).toBe(true);
    expect(restrictedPayload.is_global).toBe(true);
    expect(restrictedPayload.integration).toEqual({
      id: restrictedIntegrationId,
      type: 'telegram',
      name: 'Restricted Bot',
      chat_id: '777',
      message_thread_id: 42,
      allowed_repos: [{ id: allowedRepoId, full_name: 'acme/allowed' }],
    });
    expect(restrictedPayload.working_directory_restrictions).toContain(
      'This global session has no filesystem or shell access'
    );

    const [emptyIntegrationId] = await db('integrations').insert({
      type: 'telegram',
      name: 'Locked Bot',
      token_encrypted: 'enc-empty',
      config_json: JSON.stringify({}),
    });
    const [emptyUserId] = await db('users').insert({
      github_id: 203,
      username: 'locked-user',
      status: 'approved',
    });
    await db('user_telegram_settings').insert({
      user_id: emptyUserId,
      allowed_repo_ids_json: JSON.stringify([]),
    });
    const emptySessionId = await seedSession({
      user_id: emptyUserId,
      is_global: 1,
      integration_id: emptyIntegrationId,
      label: 'Empty allowlist caller',
      session_path: 'integration-workspaces/locked-sid',
    });
    const emptySession = await db('sessions').where({ id: emptySessionId }).first();
    const emptyInfoTool = createCurrentSessionInfoMcpTool(
      createSessionAgentContext(emptySession, app)
    );
    const emptyPayload = parseToolResult(await emptyInfoTool.handler());
    expect(emptyPayload.ok).toBe(true);
    expect(emptyPayload.integration.allowed_repos).toEqual([]);
    expect(emptyPayload.working_directory_restrictions).toContain(
      'This global session has no filesystem or shell access'
    );

    const openInfoTool = createCurrentSessionInfoMcpTool(
      createSessionAgentContext(unrestrictedCallerSession, app)
    );
    const openPayload = parseToolResult(await openInfoTool.handler());
    expect(openPayload.ok).toBe(true);
    expect(openPayload.integration).toEqual({
      id: unrestrictedIntegrationId,
      type: 'telegram',
      name: 'Open Bot',
      chat_id: '888',
      message_thread_id: null,
      allowed_repos: null,
    });
    expect(openPayload.working_directory_restrictions).toContain(
      'This global session has no filesystem or shell access'
    );

    const plainGlobalRow = await db('sessions').where({ id: plainGlobalSessionId }).first();
    const plainInfoTool = createCurrentSessionInfoMcpTool(
      createSessionAgentContext(plainGlobalRow, app)
    );
    const plainPayload = parseToolResult(await plainInfoTool.handler());
    expect(plainPayload.ok).toBe(true);
    expect(plainPayload.integration).toBeUndefined();
    expect(plainPayload.working_directory_restrictions).toContain(
      'This global session has no filesystem or shell access'
    );
  });

  it('syncIntegrationSessionWorkspace and provisionGlobalSession isolate shell workspaces and clean up on removal/archive', async () => {
    const allowedDiskDir = path.join(REPOS_DIR, 'acme-allowed');
    const blockedDiskDir = path.join(REPOS_DIR, 'acme-blocked');
    await fs.mkdir(allowedDiskDir, { recursive: true });
    await fs.mkdir(blockedDiskDir, { recursive: true });

    try {
      // 1. Provisioning a restricted integration session creates integration-workspaces/<short_id> with only allowed repo symlinks
      const created = await app.service('sessions').create(
        {
          integration_id: restrictedIntegrationId,
          initial_prompt: 'Check allowed repo',
          agent_config_id: configId,
          agent_sdk: 'mock',
          model: 'mock-standard',
        },
        { user: { id: user.id } }
      );
      await app.service('sessions')._awaitProvisioning(created.id);
      const provisioned = await db('sessions').where({ id: created.id }).first();
      const expectedRel = integrationWorkspaceRelativePath(provisioned.short_id);
      const workspaceAbs = resolveDataDirRelativePath(expectedRel);

      expect(provisioned.session_path).toBe(expectedRel);
      const initialEntries = await fs.readdir(workspaceAbs);
      expect(initialEntries).toEqual(['acme-allowed']);
      const linkStat = await fs.lstat(path.join(workspaceAbs, 'acme-allowed'));
      expect(linkStat.isSymbolicLink()).toBe(true);
      expect(await fs.readlink(path.join(workspaceAbs, 'acme-allowed'))).toBe(allowedDiskDir);

      // 2. Updating allowlist refreshes symlinks (swap allowed repo to blocked repo)
      await db('user_telegram_settings')
        .where({ user_id: user.id })
        .update({ allowed_repo_ids_json: JSON.stringify([blockedRepoId]) });
      const swapped = await syncIntegrationSessionWorkspace(db, provisioned);
      expect(swapped.restricted).toBe(true);
      expect(swapped.relativePath).toBe(expectedRel);
      expect(await fs.readdir(workspaceAbs)).toEqual(['acme-blocked']);
      expect(await fs.readlink(path.join(workspaceAbs, 'acme-blocked'))).toBe(blockedDiskDir);

      // 3. Empty allowlist yields an existing, completely empty workspace directory
      await db('user_telegram_settings')
        .where({ user_id: user.id })
        .update({ allowed_repo_ids_json: JSON.stringify([]) });
      const emptied = await syncIntegrationSessionWorkspace(db, provisioned);
      expect(emptied.restricted).toBe(true);
      expect(await fs.readdir(workspaceAbs)).toEqual([]);

      // 4. Archiving cleans up the isolated workspace directory
      await app.service('sessions').archive(created.id, { user: { id: user.id } });
      await expect(fs.access(workspaceAbs)).rejects.toThrow();

      // 5. Unrestricted user uses shared 'repos' path and removeIntegrationSessionWorkspace removes manually synced dirs
      await db('user_telegram_settings')
        .where({ user_id: user.id })
        .update({ allowed_repo_ids_json: null });
      const openCreated = await app.service('sessions').create(
        {
          integration_id: unrestrictedIntegrationId,
          initial_prompt: 'Open workspace',
          agent_config_id: configId,
          agent_sdk: 'mock',
          model: 'mock-standard',
        },
        { user: { id: user.id } }
      );
      await app.service('sessions')._awaitProvisioning(openCreated.id);
      const openProvisioned = await db('sessions').where({ id: openCreated.id }).first();
      expect(openProvisioned.session_path).toBe('repos');

      // Direct removeIntegrationSessionWorkspace test (and safety against removing 'repos')
      await db('user_telegram_settings')
        .where({ user_id: user.id })
        .update({ allowed_repo_ids_json: JSON.stringify([allowedRepoId]) });
      const manualSession = {
        id: 9999,
        short_id: 'manual-ws-test',
        user_id: user.id,
        is_global: 1,
        integration_id: restrictedIntegrationId,
        session_path: null,
      };
      const synced = await syncIntegrationSessionWorkspace(db, manualSession);
      manualSession.session_path = synced.relativePath;
      expect(await fs.readdir(synced.absolutePath)).toEqual(['acme-allowed']);
      await removeIntegrationSessionWorkspace(manualSession);
      await expect(fs.access(synced.absolutePath)).rejects.toThrow();
      // Must never remove 'repos'
      await removeIntegrationSessionWorkspace({ session_path: 'repos' });
      await expect(fs.access(REPOS_DIR)).resolves.toBeUndefined();
    } finally {
      await fs.rm(allowedDiskDir, { recursive: true, force: true });
      await fs.rm(blockedDiskDir, { recursive: true, force: true });
    }
  });
});
