import { describe, it, expect, beforeEach, vi } from 'vitest';
import { feathers } from 'feathers';

vi.mock('../baguette-models-for-user.js', () => ({
  loadModelsForSdk: vi.fn().mockResolvedValue([{ id: 'sonnet', display_name: 'Sonnet' }]),
}));

vi.mock('../../agent-sdks/ensure-builtins-registered.js', () => ({
  ensureBuiltInSdkPluginsRegistered: vi.fn().mockResolvedValue(undefined),
}));

import {
  createTestDb,
  testSessionAgentDefaults,
  insertTestSession,
  testMessageRow,
} from '../../test-utils/db.js';
import { insertTestAgentConfig } from '../../test-utils/agent-configs.js';
import { useClaudeAgentStub } from '../../test-utils/agent-sdks.js';
import { registerMessagesService } from '../feathers/messages.service.js';
import { registerQueuedMessagesService } from '../feathers/queued-messages.service.js';
import { registerAgentsService } from '../feathers/agents.service.js';
import { createAccountContext } from '../mcp/lib/account-context.js';
import { createCreateSessionMessageTool } from '../mcp/tools/create-agent-message.js';
import { resolveMcpActionApproval } from '../session-action-approval.js';
import { acpBuildToolCallStart, acpBuildToolCallComplete } from '../../agent-sdks/acp-mapping.ts';

const db = createTestDb();

function parseToolResult(result) {
  return JSON.parse(result.content[0].text);
}

async function persistToolCallRow(sessionId, agentId, toolName, args, rawResult) {
  const start = acpBuildToolCallStart(
    `call-${toolName}-${Date.now()}`,
    `mcp__baguette__${toolName}`,
    {
      tool: toolName,
      ...args,
    }
  );
  const done = acpBuildToolCallComplete(start, { rawResult });
  const rowData = await testMessageRow(db, sessionId, {
    agent_id: agentId,
    type: 'tool_call',
    message_json: JSON.stringify(done),
  });
  const [id] = await db('session_messages').insert(rowData);
  return id;
}

describe('session action approval (CreateSession / CreateSessionMessage)', () => {
  let app;
  let user;
  let repoId;
  let claudeConfigId;
  let repoSessionId;
  let repoSession;
  let repoPrimaryAgent;
  let targetSessionId;
  let globalSessionId;
  let globalSession;
  let globalPrimaryAgent;
  let createSessionSpy;

  beforeEach(async () => {
    const [userId] = await db('users').insert({
      github_id: 501,
      username: 'approver',
      status: 'approved',
    });
    claudeConfigId = await insertTestAgentConfig(db, userId, { apiKey: 'sk-ant-test' });
    await db('users')
      .where({ id: userId })
      .update({
        agent_default_config_id: claudeConfigId,
        agent_default_model: JSON.stringify({ model: 'sonnet', model_params: null }),
      });
    user = await db('users').where({ id: userId }).first();

    [repoId] = await db('repos').insert({
      full_name: 'acme/app',
      stripped_name: 'acme-app',
      repo_path: '/tmp/acme-app.git',
      default_branch: 'main',
    });
    await db('user_repos').insert({ user_id: userId, repo_id: repoId });

    repoSessionId = await insertTestSession(db, {
      user_id: userId,
      repo_id: repoId,
      repo_full_name: 'acme/app',
      short_id: 'repo01',
      label: 'Repo caller',
      initial_prompt: 'Do repo work',
      base_branch: 'main',
      local_branch: 'feat/caller',
      status: 'stopped',
      ...testSessionAgentDefaults,
      agent_config_id: claudeConfigId,
    });
    repoSession = await db('sessions').where({ id: repoSessionId }).first();
    repoPrimaryAgent = await db('agents')
      .where({ session_id: repoSessionId, is_primary: 1 })
      .first();

    targetSessionId = await insertTestSession(db, {
      user_id: userId,
      repo_id: repoId,
      repo_full_name: 'acme/app',
      short_id: 'targ01',
      label: 'Target session',
      initial_prompt: 'Target work',
      base_branch: 'main',
      local_branch: 'feat/target',
      status: 'stopped',
      ...testSessionAgentDefaults,
      agent_config_id: claudeConfigId,
    });

    globalSessionId = await insertTestSession(db, {
      user_id: userId,
      is_global: true,
      repo_full_name: '',
      session_path: 'repos',
      base_branch: '',
      short_id: 'glob01',
      label: 'Global orchestrator',
      initial_prompt: 'Orchestrate',
      status: 'stopped',
      ...testSessionAgentDefaults,
      agent_config_id: claudeConfigId,
    });
    globalSession = await db('sessions').where({ id: globalSessionId }).first();
    globalPrimaryAgent = await db('agents')
      .where({ session_id: globalSessionId, is_primary: 1 })
      .first();

    createSessionSpy = vi.fn().mockResolvedValue({ id: 999 });

    app = feathers();
    app.set('db', db);
    app.use('users', {
      async get(id) {
        return db('users').where({ id }).first();
      },
    });
    app.use('repos', {
      async find() {
        return { data: [{ id: repoId, full_name: 'acme/app', default_branch: 'main' }] };
      },
    });
    app.use('agent-configs', {
      async find() {
        return [];
      },
      registerSdk() {},
      dispatchCreatedMessage: vi.fn().mockResolvedValue(undefined),
      getSdkMeta(sdk) {
        return sdk === 'claude' ? { key: 'claude', servicePath: 'claude-agent' } : null;
      },
    });
    app.use('sessions', {
      async get(id) {
        return db('sessions').where({ id }).first();
      },
      async patch(id, data) {
        await db('sessions').where({ id }).update(data);
        return db('sessions').where({ id }).first();
      },
      onMessageCreated: vi.fn().mockResolvedValue(undefined),
      create: createSessionSpy,
    });
    registerAgentsService(app);
    useClaudeAgentStub(
      app,
      {
        onMessageCreated: vi.fn().mockResolvedValue(undefined),
        syncSessionSettingsFromPatch: vi.fn(),
      },
      ['onMessageCreated', 'syncSessionSettingsFromPatch']
    );
    registerQueuedMessagesService(app);
    registerMessagesService(app);
    await app.setup();
  });

  it('repo session CreateSessionMessage to another session requests approval and sends only on accept', async () => {
    const ctx = createAccountContext(user, app, {
      callerSession: repoSession,
      callerAgent: repoPrimaryAgent,
    });
    const tool = createCreateSessionMessageTool(ctx);
    const args = { session_id: targetSessionId, text: 'Please rebase onto main' };

    const rawResult = await tool.handler(args);
    const parsed = parseToolResult(rawResult);
    expect(parsed.ok).toBe(true);
    expect(parsed.approval_requested).toBe(true);
    expect(parsed.tool).toBe('CreateSessionMessage');
    expect(parsed.target_session_id).toBe(targetSessionId);
    expect(parsed.target_session_label).toBe('Target session');

    const beforeMessages = await db('session_messages').where({
      session_id: targetSessionId,
      type: 'user',
    });
    expect(beforeMessages).toHaveLength(0);

    const msgId = await persistToolCallRow(
      repoSessionId,
      repoPrimaryAgent.id,
      'CreateSessionMessage',
      args,
      rawResult
    );

    const resolved = await resolveMcpActionApproval(app, repoSession, {
      requestId: parsed.request_id,
      decision: 'accept',
    });

    expect(resolved.ok).toBe(true);
    expect(resolved.patched).toBe(true);
    expect(resolved.outcome).toBe('approved');
    expect(resolved.message_id).toBe(msgId);
    expect(resolved.result.message_id).toBeTruthy();

    const afterMessages = await db('session_messages').where({
      session_id: targetSessionId,
      type: 'user',
    });
    expect(afterMessages).toHaveLength(1);
    expect(JSON.parse(afterMessages[0].message_json).content).toBe('Please rebase onto main');

    const notifications = await db('session_messages').where({
      session_id: repoSessionId,
      type: 'user',
      subtype: 'baguette',
    });
    expect(notifications).toHaveLength(1);
    expect(notifications[0].message_json).toContain(`message_id: ${resolved.result.message_id}`);
  });

  it('repo session CreateSessionMessage deny does not deliver to target session', async () => {
    const ctx = createAccountContext(user, app, {
      callerSession: repoSession,
      callerAgent: repoPrimaryAgent,
    });
    const tool = createCreateSessionMessageTool(ctx);
    const args = { session_id: targetSessionId, text: 'Blocked cross-session message' };

    const rawResult = await tool.handler(args);
    const parsed = parseToolResult(rawResult);
    expect(parsed.approval_requested).toBe(true);

    await persistToolCallRow(
      repoSessionId,
      repoPrimaryAgent.id,
      'CreateSessionMessage',
      args,
      rawResult
    );

    const resolved = await resolveMcpActionApproval(app, repoSession, {
      requestId: parsed.request_id,
      decision: 'deny',
    });

    expect(resolved.outcome).toBe('denied');
    const targetMessages = await db('session_messages').where({
      session_id: targetSessionId,
      type: 'user',
    });
    expect(targetMessages).toHaveLength(0);
  });

  it('global session CreateSessionMessage executes immediately without approval', async () => {
    const ctx = createAccountContext(user, app, {
      callerSession: globalSession,
      callerAgent: globalPrimaryAgent,
    });

    const msgRes = parseToolResult(
      await createCreateSessionMessageTool(ctx).handler({
        session_id: targetSessionId,
        text: 'Hello from global',
      })
    );
    expect(msgRes.ok).toBe(true);
    expect(msgRes.approval_requested).toBeUndefined();
    expect(msgRes.message_id).toBeTruthy();
  });

  it('repo session CreateSessionMessage targeting itself executes immediately without approval', async () => {
    const ctx = createAccountContext(user, app, {
      callerSession: repoSession,
      callerAgent: repoPrimaryAgent,
    });
    const msgRes = parseToolResult(
      await createCreateSessionMessageTool(ctx).handler({
        session_id: repoSessionId,
        text: 'Self reminder',
      })
    );
    expect(msgRes.ok).toBe(true);
    expect(msgRes.approval_requested).toBeUndefined();
    expect(msgRes.message_id).toBeTruthy();
  });
});
