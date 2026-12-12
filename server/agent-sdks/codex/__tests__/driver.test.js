import { describe, it, expect, vi } from 'vitest';
import { createCodexDriver } from '../driver.ts';
import { codexHomeForUser } from '../env.js';

function makeFakeAcpClient(overrides = {}) {
  const listeners = new Set();
  const emitUpdate = (notification) => {
    for (const cb of listeners) cb(notification);
  };
  return {
    stderrTail: '',
    emitUpdate,
    onSessionUpdate: vi.fn((cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }),
    initialize: vi.fn().mockResolvedValue({ protocolVersion: 1 }),
    authenticate: vi.fn().mockResolvedValue(undefined),
    newSession: vi.fn().mockResolvedValue({
      sessionId: 'acp-new-1',
      configOptions: [
        {
          id: 'model',
          type: 'select',
          options: [{ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
        },
      ],
    }),
    resumeSession: vi.fn().mockResolvedValue({ sessionId: 'acp-resumed-1' }),
    setModel: vi.fn().mockResolvedValue({}),
    setConfigOption: vi.fn().mockResolvedValue({}),
    prompt: vi.fn().mockResolvedValue({ stopReason: 'end_turn' }),
    cancel: vi.fn().mockResolvedValue(undefined),
    closeSession: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const startCtx = {
  app: { get: () => undefined, service: () => undefined },
  sdk: 'codex',
  session: { id: 1, user_id: 2 },
  agent: {
    id: 11,
    session_id: 1,
    name: 'builder',
    agent_type: 'builder',
    is_primary: 1,
    status: 'idle',
  },
  channel: 'chat',
  userId: 2,
  turnId: 1,
  turnModel: { model: 'gpt-5.3-codex', modelParams: null },
  turnAgentConfigId: 5,
  cwd: '/tmp/wt',
  baguetteTools: [],
};

describe('codex driver', () => {
  it('sets the model and reasoning effort through ACP config options', async () => {
    const client = makeFakeAcpClient();
    const driver = createCodexDriver(
      { app: { get: () => undefined, service: () => undefined }, config: null },
      { spawnClient: () => client, startMcpBridge: vi.fn() }
    );

    await driver.start(startCtx);
    const opened = await driver.newSession({
      cwd: '/tmp/wt',
      model: 'gpt-5.3-codex',
      modelParams: [{ id: 'reasoning_effort', value: 'high' }],
    });

    expect(opened.sessionId).toBe('acp-new-1');
    expect(client.setConfigOption).toHaveBeenCalledWith('acp-new-1', 'model', 'gpt-5.3-codex');
    expect(client.setConfigOption).toHaveBeenCalledWith('acp-new-1', 'reasoning_effort', 'high');
    expect(client.setModel).not.toHaveBeenCalled();
    await driver.close();
  });

  it('falls back to setModel when the model config option is rejected', async () => {
    const client = makeFakeAcpClient({
      setConfigOption: vi.fn(async (_sessionId, configId) => {
        if (configId === 'model') throw new Error('unknown config');
        return {};
      }),
    });
    const driver = createCodexDriver(
      { app: { get: () => undefined }, config: null },
      { spawnClient: () => client }
    );

    await driver.start(startCtx);
    await driver.newSession({ cwd: '/tmp/wt', model: 'gpt-5.3-codex' });
    expect(client.setModel).toHaveBeenCalledWith('acp-new-1', 'gpt-5.3-codex');
    await driver.close();
  });

  it('completeText selects the model with setConfigOption', async () => {
    const client = makeFakeAcpClient({
      prompt: vi.fn(async () => {
        client.emitUpdate({
          sessionId: 'acp-new-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '  OK  ' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });
    const driver = createCodexDriver(
      { app: { get: () => undefined }, config: { api_key: 'sk-test' } },
      { spawnClient: () => client }
    );
    const ac = new AbortController();
    const text = await driver.completeText({
      app: { get: () => undefined },
      userId: 2,
      cwd: '/tmp/wt',
      prompt: 'Reply OK',
      model: 'gpt-5.3-codex',
      signal: ac.signal,
    });

    expect(text).toBe('OK');
    expect(client.setConfigOption).toHaveBeenCalledWith('acp-new-1', 'model', 'gpt-5.3-codex');
    expect(client.setModel).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalled();
  });

  it('spawns sessions with a per-user CODEX_HOME and honors extra-env overrides', async () => {
    const spawnCalls = [];
    const client = makeFakeAcpClient();
    const driver = createCodexDriver(
      { app: { get: () => undefined }, config: null },
      {
        spawnClient: (opts) => {
          spawnCalls.push(opts);
          return client;
        },
      }
    );

    await driver.start(startCtx);
    expect(spawnCalls[0].env.CODEX_HOME).toBe(codexHomeForUser(startCtx.userId));
    await driver.close();

    const overrideDriver = createCodexDriver(
      { app: { get: () => undefined }, config: null },
      {
        spawnClient: (opts) => {
          spawnCalls.push(opts);
          return client;
        },
        sessionEnv: () => ({ CODEX_HOME: '/custom/home' }),
      }
    );
    await overrideDriver.start(startCtx);
    const lastCall = spawnCalls[spawnCalls.length - 1];
    expect(lastCall.env.CODEX_HOME).toBe('/custom/home');
    await overrideDriver.close();
  });

  it('completeText spawns with the per-user CODEX_HOME for the calling user', async () => {
    const spawnCalls = [];
    const client = makeFakeAcpClient();
    const driver = createCodexDriver(
      { app: { get: () => undefined }, config: null },
      {
        spawnClient: (opts) => {
          spawnCalls.push(opts);
          return client;
        },
      }
    );
    const ac = new AbortController();
    await driver.completeText({
      app: { get: () => undefined },
      userId: 5,
      cwd: '/tmp/wt',
      prompt: 'Reply OK',
      signal: ac.signal,
    });
    expect(spawnCalls[0].env.CODEX_HOME).toBe(codexHomeForUser(5));
  });

  it('completeText authenticates and retries newSession when the API key is required', async () => {
    const authErr = Object.assign(new Error('Authentication required'), { code: -32000 });
    const client = makeFakeAcpClient({
      newSession: vi
        .fn()
        .mockRejectedValueOnce(authErr)
        .mockResolvedValueOnce({ sessionId: 'acp-authed-1' }),
      prompt: vi.fn(async () => {
        client.emitUpdate({
          sessionId: 'acp-authed-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'ready' },
          },
        });
        return { stopReason: 'end_turn' };
      }),
    });
    const driver = createCodexDriver(
      { app: { get: () => undefined }, config: { api_key: 'sk-test' } },
      { spawnClient: () => client }
    );
    const ac = new AbortController();
    const text = await driver.completeText({
      app: { get: () => undefined },
      userId: 2,
      cwd: '/tmp/wt',
      prompt: 'Reply',
      model: 'gpt-5.3-codex',
      signal: ac.signal,
    });

    expect(text).toBe('ready');
    expect(client.authenticate).toHaveBeenCalledWith('api-key');
    expect(client.newSession).toHaveBeenCalledTimes(2);
    expect(client.closeSession).toHaveBeenCalledWith('acp-authed-1');
  });
});
