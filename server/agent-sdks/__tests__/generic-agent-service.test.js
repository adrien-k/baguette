import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GenericAgentService } from '../generic-agent-service.ts';
import { registerSdkPlugin } from '../registry.js';
import { acpToolCallBuilders } from '../acp-mapping.ts';

registerSdkPlugin({
  key: 'fake',
  label: 'Fake',
  servicePath: 'fake-agent',
  toolCallBuilders: acpToolCallBuilders,
});

function makeFakeApp({
  sdkContextWipedHint = 0,
  getAgentSdk = () => 'fake',
  sessionMessages = [],
  budgetState = null,
} = {}) {
  const budget = budgetState ?? {
    sessionLimit: null,
    userDailyLimit: null,
    userMonthlyLimit: null,
    alertPct: 80,
    spent: 0,
  };
  const services = new Map();
  const messagesCreated = [];
  const messagesPatched = [];
  const agentsPatched = [];
  const dbUpdates = [];
  const usageCreated = [];
  const emitted = [];

  const mockDb = (table) => {
    const state = { conds: null, summed: false };
    const builder = {
      where(conds) {
        if (conds && typeof conds === 'object') state.conds = conds;
        return builder;
      },
      sum() {
        state.summed = true;
        return builder;
      },
      whereNot() {
        return builder;
      },
      whereNotIn() {
        return builder;
      },
      whereIn() {
        return builder;
      },
      whereNotNull() {
        return builder;
      },
      andWhere() {
        return builder;
      },
      limit() {
        return builder;
      },
      select() {
        return builder;
      },
      orderBy() {
        return builder;
      },
      then(resolve, reject) {
        return Promise.resolve([]).then(resolve, reject);
      },
      first: async () => {
        if (table === 'usage' && state.summed) {
          return { spent: budget.spent ?? 0 };
        }
        if (table === 'users') {
          return {
            id: state.conds?.id ?? 10,
            owner: 1,
            budget_alert_pct: budget.alertPct ?? 80,
            daily_budget_usd: budget.userDailyLimit ?? null,
            monthly_budget_usd: budget.userMonthlyLimit ?? null,
          };
        }
        if (table === 'sessions') {
          return {
            id: state.conds?.id ?? 1,
            user_id: 10,
            status: 'running',
            session_path: null,
            loop_id: budget.loopId ?? null,
            max_budget_usd: budget.sessionLimit ?? null,
          };
        }
        if (table === 'agents') {
          return {
            id: state.conds?.id ?? 2,
            session_id: 1,
            name: 'builder',
            agent_type: 'builder',
            is_primary: 1,
            status: 'idle',
            agent_sdk: getAgentSdk(),
            model: 'fake-model',
            sdk_context_wiped_hint: sdkContextWipedHint,
          };
        }
        if (table === 'agent_configs') {
          return { id: state.conds?.id ?? 5, user_id: 10, sdk: 'fake', api_key_encrypted: null };
        }
        if (table === 'session_messages') {
          return sessionMessages.find((row) => row.id === state.conds?.id) ?? null;
        }
        return undefined;
      },
      update: async (patch) => {
        dbUpdates.push({ table, patch });
        return 1;
      },
      increment: async () => 1,
    };
    return builder;
  };

  services.set('messages', {
    create: async (data) => {
      const row = { id: messagesCreated.length + 100, ...data };
      messagesCreated.push(row);
      return row;
    },
    patch: async (id, patch) => {
      messagesPatched.push({ id, patch });
      return { id, ...patch };
    },
  });

  services.set('agents', {
    patch: async (id, patch) => {
      agentsPatched.push({ id, patch });
      return { id, ...patch };
    },
  });

  services.set('sessions', {
    emit: (event, payload) => emitted.push({ event, payload }),
    onTurnStart: async () => {},
    onTurnComplete: async () => {},
    flushNextQueuedTurn: async () => {},
    insertUsageRow: async (_session, row) => {
      usageCreated.push(row);
      return 1;
    },
  });

  services.set('usage', {
    create: async (data) => {
      usageCreated.push(data);
      return data;
    },
  });

  const app = {
    get: (key) => (key === 'db' ? mockDb : undefined),
    service: (name) => services.get(name),
    use: () => {},
    emit: (event, payload) => emitted.push({ event, payload }),
    on: () => {},
    services: {},
  };

  return {
    app,
    messagesCreated,
    messagesPatched,
    agentsPatched,
    dbUpdates,
    usageCreated,
    emitted,
    budget,
  };
}

describe('GenericAgentService', () => {
  let fakeDriver;
  let updateListener;

  beforeEach(() => {
    updateListener = null;
    fakeDriver = {
      start: vi.fn(async () => {}),
      newSession: vi.fn(async () => ({ sessionId: 'drv-1', storedSessionId: 'stored-1' })),
      resume: vi.fn(async () => ({ sessionId: 'drv-resumed', storedSessionId: 'stored-1' })),
      prompt: vi.fn(async () => {
        updateListener?.({
          sessionId: 'drv-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Hello from fake driver!' },
          },
        });
        return {
          stopReason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
        };
      }),
      onUpdate: vi.fn((cb) => {
        updateListener = cb;
        return () => {
          updateListener = null;
        };
      }),
      cancel: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      completeText: vi.fn(async () => 'Short title'),
    };
  });

  it('runs a full turn through AgentDriver, streams ACP updates, and cleans up', async () => {
    const { app, messagesCreated, agentsPatched, usageCreated } = makeFakeApp();
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      storedSessionIdColumn: 'antigravity_session_id',
      createDriver: () => fakeDriver,
    });
    service.setup(app);

    await service.handleMessageCreated({
      id: 50,
      session_id: 1,
      agent_id: 2,
      turn_id: 7,
      type: 'user',
      agent_sdk: 'fake',
      agent_config_id: 5,
      model: 'fake-model',
      message_json: JSON.stringify({
        type: 'user',
        subtype: 'human',
        message: { role: 'user', content: 'Say hello' },
      }),
    });

    await vi.waitFor(() => {
      expect(fakeDriver.start).toHaveBeenCalledTimes(1);
      expect(fakeDriver.newSession).toHaveBeenCalledTimes(1);
      expect(fakeDriver.prompt).toHaveBeenCalledWith('drv-1', 'Say hello', expect.any(Object));
      expect(fakeDriver.closeSession).toHaveBeenCalledWith('drv-1');
      expect(fakeDriver.close).toHaveBeenCalledTimes(1);
      expect(service.getActiveSession(1)).toBeNull();
    });

    expect(agentsPatched.some((p) => p.patch.antigravity_session_id === 'stored-1')).toBe(true);
    expect(messagesCreated.some((m) => m.message_json?.includes('Hello from fake driver!'))).toBe(
      true
    );
    expect(usageCreated.length).toBe(1);
    expect(usageCreated[0].total_tokens).toBe(15);
  });

  function userTurn(id) {
    return {
      id,
      session_id: 1,
      agent_id: 2,
      turn_id: id,
      type: 'user',
      agent_sdk: 'fake',
      agent_config_id: 5,
      model: 'fake-model',
      message_json: JSON.stringify({
        type: 'user',
        subtype: 'human',
        message: { role: 'user', content: 'Say hello' },
      }),
    };
  }

  it('stops before the driver when a USD budget is spent and resumes after the cap is raised', async () => {
    const budget = {
      sessionLimit: 1,
      userDailyLimit: null,
      userMonthlyLimit: null,
      alertPct: 80,
      spent: 5,
    };
    const { app, agentsPatched, emitted } = makeFakeApp({ budgetState: budget });
    const createDriver = vi.fn(() => fakeDriver);
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      createDriver,
    });
    service.setup(app);

    await service.handleMessageCreated(userTurn(60));
    await vi.waitFor(() => {
      expect(agentsPatched.some((patch) => patch.patch.status === 'failed')).toBe(true);
    });
    expect(createDriver).not.toHaveBeenCalled();
    expect(fakeDriver.start).not.toHaveBeenCalled();
    expect(fakeDriver.prompt).not.toHaveBeenCalled();
    expect(emitted.some((event) => event.event === 'budget:alert')).toBe(true);
    expect(emitted.find((event) => event.event === 'budget:alert').payload).toEqual(
      expect.objectContaining({
        session_id: 1,
        level: 'exceeded',
        code: 'budget_exceeded',
        session_spent_usd: 5,
        session_limit_usd: 1,
      })
    );

    budget.sessionLimit = 20;
    await service.handleMessageCreated(userTurn(61));
    await vi.waitFor(() => {
      expect(fakeDriver.prompt).toHaveBeenCalledTimes(1);
    });
    expect(createDriver).toHaveBeenCalledTimes(1);
  });

  it('stops before the driver when the user daily cap is spent', async () => {
    const { app, agentsPatched } = makeFakeApp({
      budgetState: {
        sessionLimit: null,
        userDailyLimit: 2,
        userMonthlyLimit: null,
        spent: 3,
      },
    });
    const createDriver = vi.fn(() => fakeDriver);
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      createDriver,
    });
    service.setup(app);

    await service.handleMessageCreated(userTurn(62));
    await vi.waitFor(() => {
      expect(agentsPatched.some((patch) => patch.patch.status === 'failed')).toBe(true);
    });
    expect(createDriver).not.toHaveBeenCalled();
    expect(fakeDriver.start).not.toHaveBeenCalled();
    expect(fakeDriver.prompt).not.toHaveBeenCalled();
  });

  it('delegates completeText to driver and returns empty string if unsupported', async () => {
    const { app } = makeFakeApp();
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      createDriver: () => fakeDriver,
    });
    service.setup(app);

    const out = await service.completeText({ userId: 10, prompt: 'Summarize' });
    expect(out).toBe('Short title');
    expect(fakeDriver.close).toHaveBeenCalled();

    const outTwoArgs = await service.completeText('Summarize', { userId: 10, model: 'haiku' });
    expect(outTwoArgs).toBe('Short title');
    expect(fakeDriver.completeText).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: 10, prompt: 'Summarize', model: 'haiku' })
    );

    delete fakeDriver.completeText;
    const empty = await service.completeText({ userId: 10, prompt: 'Summarize' });
    expect(empty).toBe('');
  });

  it('injects a one-time hidden context-wiped hint when sdk_context_wiped_hint is set and clears the flag', async () => {
    const { app, agentsPatched } = makeFakeApp({ sdkContextWipedHint: 1 });
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      storedSessionIdColumn: 'antigravity_session_id',
      createDriver: () => fakeDriver,
    });
    service.setup(app);

    await service.handleMessageCreated({
      id: 51,
      session_id: 1,
      agent_id: 2,
      turn_id: 8,
      type: 'user',
      agent_sdk: 'fake',
      agent_config_id: 5,
      model: 'fake-model',
      message_json: JSON.stringify({
        type: 'user',
        subtype: 'human',
        message: { role: 'user', content: 'Continue working' },
      }),
    });

    await vi.waitFor(() => {
      expect(fakeDriver.prompt).toHaveBeenCalledTimes(1);
    });

    const [, promptText, promptOpts] = fakeDriver.prompt.mock.calls[0];
    expect(promptText).toContain('<SYSTEM_MESSAGE>');
    expect(promptText).toContain('context has been wiped out');
    expect(promptText).toContain('GetAgentMessages');
    expect(promptText).toContain('session_id: 1');
    expect(promptText).toContain('agent_id: 2');
    expect(promptText).toContain('message_id');
    expect(promptText).toContain('Continue working');

    const payloadContent = promptOpts.payload.content ?? promptOpts.payload.message?.content;
    expect(payloadContent).toContain('<SYSTEM_MESSAGE>');
    expect(payloadContent).toContain('Continue working');

    expect(agentsPatched.some((p) => p.id === 2 && p.patch.sdk_context_wiped_hint === 0)).toBe(
      true
    );
  });

  it('keeps sdk_context_wiped_hint set if the turn fails before completing', async () => {
    fakeDriver.prompt = vi.fn(async () => ({
      stopReason: 'error',
      errorMessage: 'Transient failure',
      usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    }));
    const { app, agentsPatched } = makeFakeApp({ sdkContextWipedHint: 1 });
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      storedSessionIdColumn: 'antigravity_session_id',
      createDriver: () => fakeDriver,
    });
    service.setup(app);

    await service.handleMessageCreated({
      id: 52,
      session_id: 1,
      agent_id: 2,
      turn_id: 9,
      type: 'user',
      agent_sdk: 'fake',
      agent_config_id: 5,
      model: 'fake-model',
      message_json: JSON.stringify({
        type: 'user',
        subtype: 'human',
        message: { role: 'user', content: 'Retry this' },
      }),
    });

    await vi.waitFor(() => {
      expect(fakeDriver.prompt).toHaveBeenCalledTimes(1);
    });
    await vi.waitFor(() => {
      expect(service.getActiveSession(1)).toBeNull();
    });

    expect(agentsPatched.some((p) => p.patch.sdk_context_wiped_hint === 0)).toBe(false);
  });

  it('does not clear sdk_context_wiped_hint if the agent switched to a different SDK before the turn completed', async () => {
    let currentAgentSdk = 'fake';
    fakeDriver.prompt = vi.fn(async () => {
      currentAgentSdk = 'other-sdk';
      return {
        stopReason: 'end_turn',
        usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
      };
    });
    const { app, agentsPatched } = makeFakeApp({
      sdkContextWipedHint: 1,
      getAgentSdk: () => currentAgentSdk,
    });
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      storedSessionIdColumn: 'antigravity_session_id',
      createDriver: () => fakeDriver,
    });
    service.setup(app);

    await service.handleMessageCreated({
      id: 53,
      session_id: 1,
      agent_id: 2,
      turn_id: 10,
      type: 'user',
      agent_sdk: 'fake',
      agent_config_id: 5,
      model: 'fake-model',
      message_json: JSON.stringify({
        type: 'user',
        subtype: 'human',
        message: { role: 'user', content: 'In-flight turn' },
      }),
    });

    await vi.waitFor(() => {
      expect(fakeDriver.prompt).toHaveBeenCalledTimes(1);
    });
    await vi.waitFor(() => {
      expect(service.getActiveSession(1)).toBeNull();
    });

    expect(agentsPatched.some((p) => p.patch.sdk_context_wiped_hint === 0)).toBe(false);
  });

  it('clearContext drops stored SDK session ids and posts a context-cleared status', async () => {
    const { app, agentsPatched, messagesCreated } = makeFakeApp();
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      storedSessionIdColumn: 'antigravity_session_id',
      createDriver: () => fakeDriver,
    });
    service.setup(app);

    await expect(service.clearContext({ agentId: 2, userId: 10 })).resolves.toEqual({ ok: true });

    expect(agentsPatched.some((p) => p.id === 2 && p.patch.antigravity_session_id === null)).toBe(
      true
    );
    expect(messagesCreated).toHaveLength(1);
    expect(JSON.parse(messagesCreated[0].message_json)).toMatchObject({
      type: 'system',
      subtype: 'status',
      status: 'Context cleared',
    });
  });

  it('prepends the carried assistant message when the loop turn names one', async () => {
    const { app } = makeFakeApp({
      sessionMessages: [
        {
          id: 9,
          message_json: JSON.stringify({
            type: 'assistant',
            blocks: [
              { type: 'thinking', thinking: 'hidden' },
              { type: 'text', text: 'I updated the lockfile.' },
            ],
          }),
        },
      ],
    });
    const service = new GenericAgentService({
      key: 'fake',
      label: 'Fake',
      servicePath: 'fake-agent',
      storedSessionIdColumn: 'antigravity_session_id',
      createDriver: () => fakeDriver,
    });
    service.setup(app);

    await service.handleMessageCreated({
      id: 54,
      session_id: 1,
      agent_id: 2,
      turn_id: 11,
      type: 'user',
      agent_sdk: 'fake',
      agent_config_id: 5,
      model: 'fake-model',
      message_json: JSON.stringify({
        type: 'user',
        source: 'loop',
        subtype: 'loop',
        content: 'Check the dependencies',
        carried_message_id: 9,
      }),
    });

    await vi.waitFor(() => {
      expect(fakeDriver.prompt).toHaveBeenCalledTimes(1);
    });

    const [, promptText] = fakeDriver.prompt.mock.calls[0];
    expect(promptText).toContain('context was cleared');
    expect(promptText).toContain('I updated the lockfile.');
    expect(promptText).not.toContain('hidden');
    expect(promptText).toContain('Check the dependencies');
  });

  it('watchdog force-fails stalled turn, flushes next turn, and ignores late writes', async () => {
    vi.useFakeTimers();
    const prevTimeout = process.env.AGENT_TURN_START_TIMEOUT_MS;
    process.env.AGENT_TURN_START_TIMEOUT_MS = '1000';
    try {
      const { app, messagesCreated, agentsPatched, emitted } = makeFakeApp();
      let resolveFirstPrompt;
      let resolveSecondPrompt;
      let promptCalls = 0;
      let firstPromptSignal;
      fakeDriver.prompt = vi.fn(async (_sid, _text, opts) => {
        promptCalls += 1;
        if (promptCalls === 1) {
          firstPromptSignal = opts.signal;
          return new Promise((resolve) => {
            resolveFirstPrompt = resolve;
          });
        }
        // Second turn stays active briefly so we can verify the first turn's late exit
        // does not delete the second turn's activeSessions entry.
        return new Promise((resolve) => {
          resolveSecondPrompt = resolve;
        });
      });

      const service = new GenericAgentService({
        key: 'fake',
        label: 'Fake',
        servicePath: 'fake-agent',
        createDriver: () => fakeDriver,
      });
      service.setup(app);

      // When the watchdog flushes via flushNextQueuedTurn, immediately start a second turn
      // without invoking onTurnComplete (which would auto-push).
      let secondTurnStarted = false;
      let secondTurnPromise;
      const onTurnCompleteSpy = vi.fn(async () => {});
      app.service('sessions').onTurnComplete = onTurnCompleteSpy;
      app.service('sessions').flushNextQueuedTurn = vi.fn().mockImplementationOnce(async () => {
        secondTurnStarted = true;
        secondTurnPromise = service.handleMessageCreated({
          id: 56,
          session_id: 1,
          agent_id: 2,
          turn_id: 56,
          type: 'user',
          agent_sdk: 'fake',
          agent_config_id: 5,
          model: 'fake-model',
          message_json: JSON.stringify({ type: 'user', message: { content: 'Queued' } }),
        });
      });

      const firstTurnPromise = service.handleMessageCreated({
        id: 55,
        session_id: 1,
        agent_id: 2,
        turn_id: 55,
        type: 'user',
        agent_sdk: 'fake',
        agent_config_id: 5,
        model: 'fake-model',
        message_json: JSON.stringify({ type: 'user', message: { content: 'Stuck' } }),
      });

      await vi.waitFor(() => {
        expect(fakeDriver.prompt).toHaveBeenCalledTimes(1);
      });
      await vi.advanceTimersByTimeAsync(2000);

      expect(secondTurnStarted).toBe(true);
      expect(onTurnCompleteSpy).not.toHaveBeenCalled();
      expect(firstPromptSignal?.aborted).toBe(true);
      expect(fakeDriver.cancel).toHaveBeenCalledWith('drv-1');
      expect(agentsPatched.some((p) => p.patch.status === 'failed')).toBe(true);
      expect(emitted.some((e) => e.event === 'app:error')).toBe(true);

      // Wait for the second turn to register in _activeSessions.
      await vi.advanceTimersByTimeAsync(50);
      const secondActive = service.getActiveSession(1);
      expect(secondActive?.turnId).toBe(56);

      // Late update and late resolution from the first turn must be ignored and must not
      // clobber the second turn's activeSessions entry.
      const msgCountBeforeLate = messagesCreated.length;
      updateListener?.({
        sessionId: 'drv-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Late ghost output' },
        },
      });
      resolveFirstPrompt({ stopReason: 'end_turn' });
      await firstTurnPromise;

      expect(messagesCreated.length).toBe(msgCountBeforeLate);
      expect(service.getActiveSession(1)).toBe(secondActive);

      await vi.waitFor(() => {
        expect(promptCalls).toBe(2);
      });
      resolveSecondPrompt({ stopReason: 'end_turn' });
      await secondTurnPromise;
    } finally {
      if (prevTimeout === undefined) delete process.env.AGENT_TURN_START_TIMEOUT_MS;
      else process.env.AGENT_TURN_START_TIMEOUT_MS = prevTimeout;
      vi.useRealTimers();
    }
  });

  it('watchdog closes driver when spawn/newSession hangs before driverSessionId exists', async () => {
    vi.useFakeTimers();
    const prevTimeout = process.env.AGENT_TURN_START_TIMEOUT_MS;
    process.env.AGENT_TURN_START_TIMEOUT_MS = '1000';
    try {
      const { app } = makeFakeApp();
      let resolveNewSession;
      fakeDriver.newSession = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveNewSession = resolve;
          })
      );

      const service = new GenericAgentService({
        key: 'fake',
        label: 'Fake',
        servicePath: 'fake-agent',
        createDriver: () => fakeDriver,
      });
      service.setup(app);

      void service.handleMessageCreated({
        id: 57,
        session_id: 1,
        agent_id: 2,
        turn_id: 57,
        type: 'user',
        agent_sdk: 'fake',
        agent_config_id: 5,
        model: 'fake-model',
        message_json: JSON.stringify({ type: 'user', message: { content: 'Hang spawn' } }),
      });

      await vi.waitFor(() => {
        expect(fakeDriver.newSession).toHaveBeenCalledTimes(1);
      });
      await vi.advanceTimersByTimeAsync(2000);

      expect(fakeDriver.cancel).not.toHaveBeenCalled();
      expect(fakeDriver.close).toHaveBeenCalled();

      // If newSession resolves late, prompt() must not be called.
      resolveNewSession({ sessionId: 'drv-late', storedSessionId: 'stored-late' });
      await vi.advanceTimersByTimeAsync(50);
      expect(fakeDriver.prompt).not.toHaveBeenCalled();
    } finally {
      if (prevTimeout === undefined) delete process.env.AGENT_TURN_START_TIMEOUT_MS;
      else process.env.AGENT_TURN_START_TIMEOUT_MS = prevTimeout;
      vi.useRealTimers();
    }
  });
});
