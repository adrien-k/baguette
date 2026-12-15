import { describe, it, expect, vi, beforeEach } from 'vitest';
import { reportSdkMismatchDrop } from '../agent-message-dispatch.js';

/**
 * Unit tests for the SDK-mismatch drop: a user row whose agent_sdk differs from the
 * SDK that owns the agent must leave a visible status row and revert the optimistic
 * `running` status, instead of being swallowed silently.
 */
function makeApp(agentRow) {
  const messagesCreate = vi.fn(async (data) => ({ id: 1, ...data }));
  const agentsPatch = vi.fn(async (id, data) => ({ id, ...data }));
  const app = {
    get: (key) =>
      key === 'db'
        ? (table) => ({
            where: () => ({
              first: async () => (table === 'agents' ? agentRow : undefined),
            }),
          })
        : undefined,
    service: (path) => {
      if (path === 'messages') return { create: messagesCreate };
      if (path === 'agents') return { patch: agentsPatch };
      return undefined;
    },
  };
  return { app, messagesCreate, agentsPatch };
}

const session = {
  id: 27,
  user_id: 1,
  model: 'glm-5.3-flash',
  model_params: null,
};

const row = {
  session_id: 27,
  agent_id: 9,
  turn_id: 44,
  agent_sdk: 'pi',
  agent_config_id: 7,
  model: 'glm-5.3-flash',
  model_params: null,
  type: 'user',
  message_json: JSON.stringify({ type: 'user', content: 'run the audit' }),
};

describe('reportSdkMismatchDrop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes a status row and reverts the optimistic running status', async () => {
    const { app, messagesCreate, agentsPatch } = makeApp({ id: 9, status: 'running' });

    await reportSdkMismatchDrop(app, {
      session,
      row,
      channel: 'chat',
      userId: 1,
      sdk: 'pi',
      expectedSdk: 'cursor',
    });

    expect(messagesCreate).toHaveBeenCalledOnce();
    const saved = JSON.parse(messagesCreate.mock.calls[0][0].message_json);
    expect(saved.status).toMatch(/targets agent SDK "pi"/);
    expect(saved.status).toMatch(/runs "cursor"/);
    expect(agentsPatch).toHaveBeenCalledWith(9, { status: 'stopped' }, expect.anything());
  });

  it('does not touch agents that are not marked running', async () => {
    const { app, messagesCreate, agentsPatch } = makeApp({ id: 9, status: 'approval' });

    await reportSdkMismatchDrop(app, {
      session,
      row,
      channel: 'chat',
      userId: 1,
      sdk: 'pi',
      expectedSdk: 'cursor',
    });

    expect(messagesCreate).toHaveBeenCalledOnce();
    expect(agentsPatch).not.toHaveBeenCalled();
  });

  it('still reverts the status when the status row cannot be written', async () => {
    const { app, messagesCreate, agentsPatch } = makeApp({ id: 9, status: 'running' });
    messagesCreate.mockRejectedValueOnce(new Error('db busy'));

    await reportSdkMismatchDrop(app, {
      session,
      row,
      channel: 'chat',
      userId: 1,
      sdk: 'pi',
      expectedSdk: 'cursor',
    });

    expect(agentsPatch).toHaveBeenCalledWith(9, { status: 'stopped' }, expect.anything());
  });
});
