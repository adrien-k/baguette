import { describe, it, expect, beforeEach, vi } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb, insertTestSession, testMessageRow } from '../../../../test-utils/db.js';
import { registerSessionsService } from '../../../feathers/sessions.service.js';
import { applyRequestMcpServerApproval } from '../../../request-mcp-server-approval.js';
import { createRequestMcpServerTool } from '../request-mcp-server.js';

const db = createTestDb();

function parseResult(result) {
  return JSON.parse(result.content[0].text);
}

function makeApp(messageCreate) {
  const app = feathers();
  app.set('db', db);
  app.use('users', {
    async get(id) {
      return db('users').where({ id }).first();
    },
  });
  const messages = {
    create: messageCreate,
    patch: vi.fn(async (id, data) => {
      await db('session_messages').where({ id }).update(data);
      return { id };
    }),
  };
  app.use('messages', messages);
  registerSessionsService(app);
  return app;
}

async function insertServer(userId, fields = {}) {
  const [id] = await db('user_mcp_servers').insert({
    user_id: userId,
    name: 'docs',
    transport: 'http',
    url: 'https://mcp.example/mcp',
    enabled: 1,
    description: 'Project docs',
    ...fields,
  });
  return db('user_mcp_servers').where({ id }).first();
}

describe('RequestMcpServer', () => {
  let app;
  let userId;
  let sessionId;
  let tool;
  let messageCreate;

  beforeEach(async () => {
    await db('users').insert({ github_id: 1, username: 'alice', status: 'approved' });
    userId = (await db('users').where({ username: 'alice' }).first()).id;
    const [repoId] = await db('repos').insert({ full_name: 'acme/app', repo_path: '/tmp/app' });
    sessionId = await insertTestSession(db, {
      user_id: userId,
      repo_id: repoId,
      repo_full_name: 'acme/app',
      short_id: 'mcp-req',
      initial_prompt: 'use the docs server',
      base_branch: 'main',
    });
    messageCreate = vi.fn().mockResolvedValue({ id: 900 });
    app = makeApp(messageCreate);
    await app.setup();
    tool = createRequestMcpServerTool({
      app,
      session: { id: sessionId, user_id: userId },
      userId,
      getSession: () => db('sessions').where({ id: sessionId }).first(),
    });
  });

  async function persistToolResult(result) {
    const row = await testMessageRow(db, sessionId, {
      type: 'tool_call',
      message_json: JSON.stringify({
        type: 'tool_call',
        kind: 'mcp',
        name: 'mcp__baguette__RequestMcpServer',
        args: { tool: 'RequestMcpServer', name: 'docs' },
        result,
      }),
    });
    const [id] = await db('session_messages').insert(row);
    return id;
  }

  it('asks for approval and does not attach the server yet', async () => {
    const server = await insertServer(userId);
    const result = parseResult(await tool.handler({ name: 'docs', reason: 'Need search' }));
    expect(result.ok).toBe(true);
    expect(result.approval_requested).toBe(true);
    expect(result.request_id).toBeTruthy();
    expect(result.server_id).toBe(server.id);
    expect(result.name).toBe('docs');
    expect(result.instruction).toMatch(/end your turn/i);

    const session = await db('sessions').where({ id: sessionId }).first();
    const map = session.mcp_servers ? JSON.parse(session.mcp_servers) : {};
    expect(map[String(server.id)]).not.toBe(true);
  });

  it('attaches the server after the user approves', async () => {
    const server = await insertServer(userId);
    const raw = await tool.handler({ name: 'Docs' });
    const pending = parseResult(raw);
    await persistToolResult(raw);

    const session = await db('sessions').where({ id: sessionId }).first();
    const approved = await applyRequestMcpServerApproval(app, session, {
      requestId: pending.request_id,
      decision: 'approve',
    });
    expect(approved.approval_outcome).toBe('approved');
    expect(approved.server_id).toBe(server.id);
    expect(approved.attaches_next_turn).toBe(true);

    const stored = await db('sessions').where({ id: sessionId }).first();
    expect(JSON.parse(stored.mcp_servers)[String(server.id)]).toBe(true);

    const toolRow = await db('session_messages').where({ type: 'tool_call' }).first();
    const parsed = JSON.parse(JSON.parse(toolRow.message_json).result.content[0].text);
    expect(parsed.approval_requested).toBe(false);
    expect(parsed.approval_outcome).toBe('approved');

    expect(messageCreate).toHaveBeenCalledOnce();
    const posted = JSON.parse(messageCreate.mock.calls[0][0].message_json);
    expect(posted.subtype).toBe('request_mcp_server_outcome');
    expect(posted.content).toMatch(/next agent turn/i);
    expect(posted.outcome).toBe('approved');
  });

  it('does not attach the server when the user rejects', async () => {
    const server = await insertServer(userId);
    const raw = await tool.handler({ name: 'docs' });
    const pending = parseResult(raw);
    await persistToolResult(raw);

    const session = await db('sessions').where({ id: sessionId }).first();
    const rejected = await applyRequestMcpServerApproval(app, session, {
      requestId: pending.request_id,
      decision: 'reject',
    });
    expect(rejected.approval_outcome).toBe('rejected');

    const stored = await db('sessions').where({ id: sessionId }).first();
    const map = stored.mcp_servers ? JSON.parse(stored.mcp_servers) : {};
    expect(map[String(server.id)]).not.toBe(true);

    const posted = JSON.parse(messageCreate.mock.calls[0][0].message_json);
    expect(posted.content).toMatch(/rejected/i);
    expect(posted.outcome).toBe('rejected');
  });

  it('succeeds without prompting when the server is already attached', async () => {
    const server = await insertServer(userId);
    await db('sessions')
      .where({ id: sessionId })
      .update({ mcp_servers: JSON.stringify({ [server.id]: true }) });

    const result = parseResult(await tool.handler({ namespace: 'docs' }));
    expect(result.ok).toBe(true);
    expect(result.already_attached).toBe(true);
    expect(result.session_enabled).toBe(true);
    expect(result.approval_requested).toBeUndefined();
    expect(result.server.name).toBe('docs');
  });

  it('returns an error when the server is missing or belongs to someone else', async () => {
    const missing = parseResult(await tool.handler({ name: 'docs' }));
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/not found for this user/i);

    await db('users').insert({ github_id: 2, username: 'bob', status: 'approved' });
    const bob = await db('users').where({ username: 'bob' }).first();
    await insertServer(bob.id, { name: 'docs' });

    const other = parseResult(await tool.handler({ name: 'docs' }));
    expect(other.ok).toBe(false);
    expect(other.error).toMatch(/not found for this user/i);

    const session = await db('sessions').where({ id: sessionId }).first();
    expect(session.mcp_servers == null || session.mcp_servers === '').toBe(true);
  });
});
