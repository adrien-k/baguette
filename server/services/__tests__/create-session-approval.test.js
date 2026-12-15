import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestDb, insertTestSession, testMessageRow } from '../../test-utils/db.js';
import { applyCreateSessionApproval } from '../create-session-approval.js';

const db = createTestDb();

function approvalPayload(requestId, extra = {}) {
  return {
    type: 'tool_call',
    kind: 'mcp',
    name: 'mcp__baguette__CreateSession',
    args: { tool: 'CreateSession' },
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: true,
              approval_requested: true,
              request_id: requestId,
              is_global: false,
              repo_full_name: 'acme/repo',
              base_branch: 'main',
              create_new_branch: true,
              auto_push: true,
              initial_prompt: 'hello',
              model: 'sonnet',
              model_params: null,
              agent_sdk: 'claude',
              agent_config_id: 4,
              notify_parent: false,
              is_shared: false,
              plugins: [],
              ...extra,
            },
            null,
            2
          ),
        },
      ],
    },
  };
}

describe('applyCreateSessionApproval', () => {
  let session;
  let createSpy;
  let messageCreate;
  let app;

  beforeEach(async () => {
    await db('users').insert({ github_id: 1, username: 'approver', status: 'approved' });
    const user = await db('users').where({ username: 'approver' }).first();
    const sessionId = await insertTestSession(db, {
      user_id: user.id,
      repo_full_name: 'acme/repo',
      base_branch: 'main',
      initial_prompt: 'parent',
    });
    session = await db('sessions').where({ id: sessionId }).first();
    createSpy = vi.fn().mockResolvedValue({ id: 55 });
    messageCreate = vi.fn().mockResolvedValue({ id: 900 });
    const messages = {
      create: messageCreate,
      patch: vi.fn(async (id, data) => {
        await db('session_messages').where({ id }).update(data);
        return { id };
      }),
    };
    app = {
      get: (key) => (key === 'db' ? db : undefined),
      service: (name) => {
        if (name === 'messages') return messages;
        if (name === 'sessions') return { create: createSpy };
        if (name === 'users') {
          return { get: async (id) => db('users').where({ id }).first() };
        }
        throw new Error(`unexpected service ${name}`);
      },
    };
  });

  async function insertRequest(requestId, extra) {
    const row = await testMessageRow(db, session.id, {
      type: 'tool_call',
      message_json: JSON.stringify(approvalPayload(requestId, extra)),
    });
    const [id] = await db('session_messages').insert(row);
    return id;
  }

  it('creates the session from the stored model when the user approves', async () => {
    await insertRequest('req-approve');
    const result = await applyCreateSessionApproval(app, session, {
      requestId: 'req-approve',
      decision: 'approve',
    });
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'sonnet',
        agent_sdk: 'claude',
        agent_config_id: 4,
        repo_full_name: 'acme/repo',
        base_branch: 'main',
        initial_prompt: expect.stringContaining('Started by session #'),
      }),
      expect.any(Object)
    );
    const createdPrompt = createSpy.mock.calls[0][0].initial_prompt;
    expect(createdPrompt.startsWith('hello')).toBe(true);
    expect(createdPrompt).toContain(`Started by session #${session.id}`);
    expect(createdPrompt).toContain(`CreateAgentMessage(session_id: ${session.id})`);
    expect(result.approval_outcome).toBe('created');
    expect(result.session_id).toBe(55);
    expect(result.session_path).toBe('/sessions/55');
    const stored = await db('session_messages').where({ type: 'tool_call' }).first();
    const parsed = JSON.parse(JSON.parse(stored.message_json).result.content[0].text);
    expect(parsed.approval_outcome).toBe('created');
    expect(parsed.model).toBe('sonnet');
    expect(parsed.approval_requested).toBe(false);
    expect(messageCreate).toHaveBeenCalledOnce();
    const posted = JSON.parse(messageCreate.mock.calls[0][0].message_json);
    expect(posted.subtype).toBe('create_session_outcome');
    expect(posted.content).toContain('Model: sonnet');
    expect(posted.content).toContain('/sessions/55');
  });

  it('does not create a session when the user rejects', async () => {
    await insertRequest('req-reject');
    const result = await applyCreateSessionApproval(app, session, {
      requestId: 'req-reject',
      decision: 'reject',
    });
    expect(createSpy).not.toHaveBeenCalled();
    expect(result.approval_outcome).toBe('canceled');
    const posted = JSON.parse(messageCreate.mock.calls[0][0].message_json);
    expect(posted.content).toMatch(/rejected/i);
  });

  it('does not create a second session when the request was already approved', async () => {
    await insertRequest('req-again', {
      approval_requested: false,
      approval_outcome: 'created',
      session_id: 55,
      session_path: '/sessions/55',
    });
    const result = await applyCreateSessionApproval(app, session, {
      requestId: 'req-again',
      decision: 'approve',
    });
    expect(createSpy).not.toHaveBeenCalled();
    expect(result.already).toBe(true);
    expect(result.session_id).toBe(55);
  });
});
