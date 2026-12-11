import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../feathers/agents.service.js', () => ({
  patchAgentInternal: vi.fn().mockResolvedValue({}),
}));

import { ok } from '../../../baguette-mcp-tool-result.js';
import { patchAgentInternal } from '../../../feathers/agents.service.js';
import { wrapBaguetteToolList } from '../wrap-baguette-tool-handler.js';

function makeDb({ sessionRow, builder, reviewer, extraAgents = [] }) {
  const agents = [...(builder ? [builder] : []), ...(reviewer ? [reviewer] : []), ...extraAgents];
  return (table) => {
    if (table === 'sessions') {
      return {
        where: () => ({
          first: async () => sessionRow,
        }),
      };
    }
    if (table === 'agents') {
      return {
        where: (query) => ({
          whereIn() {
            return this;
          },
          first: async () => {
            if (query.is_primary === 1) return builder;
            if (query.agent_type === 'reviewer') return reviewer;
            if (query.id != null) return agents.find((a) => a.id === query.id) ?? null;
            return null;
          },
          orderBy: async () => {
            if (query.session_id != null) {
              return agents.filter((a) => a.session_id === query.session_id);
            }
            return agents;
          },
        }),
      };
    }
    return { where: () => ({ first: async () => null }) };
  };
}

describe('wrapBaguetteToolList', () => {
  it(
    'marks awaiting user after AskUserQuestions without aborting the agent',
    { timeout: 20_000 },
    async () => {
      const abort = vi.fn();
      const sessionState = {
        channel: 'chat',
        endTurnAwaitingUser: false,
        abortController: { abort },
      };
      const builder = {
        id: 5,
        agent_sdk: 'cursor',
        agent_type: 'builder',
        is_primary: 1,
        session_id: 42,
      };
      const app = {
        get: (key) => {
          if (key === 'db') {
            return makeDb({ sessionRow: { id: 42 }, builder, reviewer: null });
          }
          return undefined;
        },
        service: (name) => {
          if (name === 'cursor-agent') {
            return { getActiveSession: () => sessionState };
          }
          return null;
        },
      };
      const session = { id: 42, user_id: 7 };
      const tools = wrapBaguetteToolList(
        session,
        app,
        [
          {
            name: 'AskUserQuestions',
            description: 'ask',
            schema: {},
            handler: async () => ({ ok: true }),
          },
        ],
        { agent: builder }
      );

      await tools[0].handler({ questions: [{ question: 'Go?' }] });

      expect(sessionState.endTurnAwaitingUser).toBe(true);
      expect(sessionState.agentId).toBe(5);
      expect(patchAgentInternal).toHaveBeenCalledWith(app, 5, { status: 'approval' }, 7);
      expect(abort).not.toHaveBeenCalled();
    }
  );

  it('marks the calling secondary builder, not the primary, when both turns are active', async () => {
    patchAgentInternal.mockClear();
    const primaryState = { channel: 'chat', endTurnAwaitingUser: false, agentId: 5 };
    const secondaryState = { channel: 'chat', endTurnAwaitingUser: false, agentId: 99 };
    const primary = {
      id: 5,
      agent_sdk: 'cursor',
      agent_type: 'builder',
      is_primary: 1,
      session_id: 42,
    };
    const secondary = {
      id: 99,
      agent_sdk: 'cursor',
      agent_type: 'builder',
      is_primary: 0,
      session_id: 42,
    };
    const getActiveSession = vi.fn((key) => {
      if (key === 42) return primaryState;
      if (key === 99) return secondaryState;
      return null;
    });
    const app = {
      get: (key) => {
        if (key === 'db') {
          return makeDb({
            sessionRow: { id: 42 },
            builder: primary,
            reviewer: null,
            extraAgents: [secondary],
          });
        }
        return undefined;
      },
      service: (name) => {
        if (name === 'cursor-agent') return { getActiveSession };
        return null;
      },
    };
    const session = { id: 42, user_id: 7 };
    const tools = wrapBaguetteToolList(
      session,
      app,
      [
        {
          name: 'AskUserQuestions',
          description: 'ask',
          schema: {},
          handler: async () => ({ ok: true }),
        },
      ],
      { agent: secondary }
    );

    await tools[0].handler({ questions: [{ question: 'Go?' }] });

    expect(getActiveSession).toHaveBeenCalledWith(99);
    expect(getActiveSession).not.toHaveBeenCalledWith(42);
    expect(secondaryState.endTurnAwaitingUser).toBe(true);
    expect(primaryState.endTurnAwaitingUser).toBe(false);
    expect(patchAgentInternal).toHaveBeenCalledWith(app, 99, { status: 'approval' }, 7);
    expect(patchAgentInternal).not.toHaveBeenCalledWith(app, 5, { status: 'approval' }, 7);
  });

  it('finds review-turn active session state via reviewTurnKey', { timeout: 20_000 }, async () => {
    const sessionState = { turnChannel: 'review', endTurnAwaitingUser: false };
    const getActiveSession = vi.fn((key) => {
      if (key === 'review:99') return sessionState;
      return null;
    });
    const builder = {
      id: 10,
      agent_sdk: 'claude',
      agent_type: 'builder',
      is_primary: 1,
      session_id: 42,
    };
    const reviewer = { id: 99, agent_sdk: 'claude', agent_type: 'reviewer', session_id: 42 };
    const app = {
      get: (key) => {
        if (key === 'db') {
          return makeDb({ sessionRow: { id: 42 }, builder, reviewer });
        }
        return undefined;
      },
      service: (name) => {
        if (name === 'claude-agent') return { getActiveSession };
        return null;
      },
    };
    const session = { id: 42, user_id: 7 };
    const tools = wrapBaguetteToolList(session, app, [
      {
        name: 'AskUserQuestions',
        description: 'ask',
        schema: {},
        handler: async () => ({ ok: true }),
      },
    ]);

    await tools[0].handler({ questions: [{ question: 'Go?' }] });

    expect(getActiveSession).toHaveBeenCalledWith(42);
    expect(getActiveSession).toHaveBeenCalledWith('review:99');
    expect(getActiveSession).toHaveBeenCalledTimes(2);
    expect(sessionState.endTurnAwaitingUser).toBe(true);
    expect(sessionState.agentId).toBe(99);
    expect(patchAgentInternal).toHaveBeenCalledWith(app, 99, { status: 'approval' }, 7);
  });

  it('does not pause for user when CreatePlan uses interactive false', async () => {
    patchAgentInternal.mockClear();
    const sessionState = { channel: 'chat', endTurnAwaitingUser: false };
    const builder = {
      id: 5,
      agent_sdk: 'cursor',
      agent_type: 'builder',
      is_primary: 1,
      session_id: 42,
    };
    const app = {
      get: (key) => {
        if (key === 'db') {
          return makeDb({ sessionRow: { id: 42 }, builder, reviewer: null });
        }
        return undefined;
      },
      service: (name) => {
        if (name === 'cursor-agent') {
          return { getActiveSession: () => sessionState };
        }
        return null;
      },
    };
    const session = { id: 42, user_id: 7 };
    const tools = wrapBaguetteToolList(session, app, [
      {
        name: 'CreatePlan',
        description: 'plan',
        schema: {},
        handler: async () => ({ ok: true }),
      },
    ]);

    await tools[0].handler({ markdown: '# Plan', interactive: false });

    expect(sessionState.endTurnAwaitingUser).toBe(false);
    expect(patchAgentInternal).not.toHaveBeenCalled();
  });

  it('does not patch approval when no active agent session exists', async () => {
    patchAgentInternal.mockClear();
    const builder = {
      id: 5,
      agent_sdk: 'cursor',
      agent_type: 'builder',
      is_primary: 1,
      session_id: 42,
    };
    const app = {
      get: (key) => {
        if (key === 'db') {
          return makeDb({ sessionRow: { id: 42 }, builder, reviewer: null });
        }
        return undefined;
      },
      service: (name) => {
        if (name === 'cursor-agent') return { getActiveSession: () => null };
        return null;
      },
    };
    const session = { id: 42, user_id: 7 };
    const tools = wrapBaguetteToolList(session, app, [
      {
        name: 'CreatePlan',
        description: 'plan',
        schema: {},
        handler: async () => ({ ok: true }),
      },
    ]);

    await tools[0].handler({ markdown: '# Plan' });

    expect(patchAgentInternal).not.toHaveBeenCalled();
  });

  it('does not mark awaiting user when EditPlan fails', async () => {
    const patch = vi.fn();
    const sessionState = { channel: 'chat', endTurnAwaitingUser: false };
    const app = {
      get: (key) => {
        if (key === 'db') {
          return () => ({
            where: () => ({
              first: async () => ({ agent_sdk: 'cursor' }),
            }),
          });
        }
        return undefined;
      },
      service: (name) => {
        if (name === 'sessions') return { patch };
        if (name === 'cursor-agent') return { getActiveSession: () => sessionState };
        return null;
      },
    };
    const session = { id: 1, user_id: 2, agent_sdk: 'cursor' };
    const failBody = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            ok: false,
            error: 'No plan exists for this session; call CreatePlan first',
          }),
        },
      ],
    };
    const tools = wrapBaguetteToolList(session, app, [
      {
        name: 'EditPlan',
        description: 'plan',
        schema: {},
        handler: async () => failBody,
      },
    ]);

    await tools[0].handler({ patches: [{ old_string: 'a', new_string: 'b' }] });

    expect(sessionState.endTurnAwaitingUser).toBe(false);
    expect(patch).not.toHaveBeenCalled();
  });

  it('marks awaiting user after GitPush approval request', async () => {
    patchAgentInternal.mockClear();
    const sessionState = { channel: 'chat', endTurnAwaitingUser: false };
    const builder = {
      id: 5,
      agent_sdk: 'cursor',
      agent_type: 'builder',
      is_primary: 1,
      session_id: 42,
    };
    const app = {
      get: (key) => {
        if (key === 'db') {
          return makeDb({ sessionRow: { id: 42 }, builder, reviewer: null });
        }
        return undefined;
      },
      service: (name) => {
        if (name === 'cursor-agent') {
          return { getActiveSession: () => sessionState };
        }
        return null;
      },
    };
    const session = { id: 42, user_id: 7 };
    const tools = wrapBaguetteToolList(session, app, [
      {
        name: 'GitPush',
        description: 'push',
        schema: {},
        handler: async () => ok({ approval_requested: true, request_id: 'req-1' }),
      },
    ]);

    await tools[0].handler({ reason: 'test' });

    expect(sessionState.endTurnAwaitingUser).toBe(true);
    expect(patchAgentInternal).toHaveBeenCalledWith(app, 5, { status: 'approval' }, 7);
  });

  it('does not mark awaiting user for non turn-ending tools', async () => {
    patchAgentInternal.mockClear();
    const sessionState = { channel: 'chat', endTurnAwaitingUser: false };
    const builder = {
      id: 5,
      agent_sdk: 'cursor',
      agent_type: 'builder',
      is_primary: 1,
      session_id: 1,
    };
    const app = {
      get: (key) => {
        if (key === 'db') {
          return makeDb({ sessionRow: { id: 1 }, builder, reviewer: null });
        }
        return undefined;
      },
      service: () => ({ getActiveSession: () => sessionState }),
    };
    const session = { id: 1, user_id: 2 };
    const tools = wrapBaguetteToolList(session, app, [
      {
        name: 'ListTodos',
        description: 'list',
        schema: {},
        handler: async () => ({ ok: true }),
      },
    ]);

    await tools[0].handler({});

    expect(sessionState.endTurnAwaitingUser).toBe(false);
    expect(patchAgentInternal).not.toHaveBeenCalled();
  });

  it('passes the active turn abortController signal to the wrapped handler', async () => {
    const controller = new AbortController();
    const sessionState = { abortController: controller };
    const agent = {
      id: 5,
      agent_sdk: 'claude',
      agent_type: 'builder',
      is_primary: 1,
      session_id: 1,
    };
    const app = {
      get: (key) => (key === 'db' ? makeDb({ sessionRow: { id: 1 }, builder: agent }) : undefined),
      service: () => ({ getActiveSession: () => sessionState }),
    };
    let receivedSignal = null;
    const tools = wrapBaguetteToolList(
      { id: 1, user_id: 2 },
      app,
      [
        {
          name: 'WatchAgent',
          description: 'watch',
          schema: {},
          handler: async (_args, extra) => {
            receivedSignal = extra?.signal ?? null;
            return ok({});
          },
        },
      ],
      { agent }
    );

    await tools[0].handler({ sync: true });

    expect(receivedSignal).toBe(controller.signal);
  });
});
