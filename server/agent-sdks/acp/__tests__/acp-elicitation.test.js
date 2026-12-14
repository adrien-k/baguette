import { describe, expect, it } from 'vitest';
import { PassThrough, Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream } from '@agentclientprotocol/sdk/unstable';
import { AcpProcessClient } from '../acp-client.ts';

const INIT_RESPONSE = {
  protocolVersion: 1,
  agentInfo: { name: 'loopback-acp', version: '0.0.1' },
  agentCapabilities: {},
};

/**
 * A fake child process whose stdio is crossed with a loopback ACP agent app so
 * `AcpProcessClient` can be exercised without spawning a real binary.
 */
function fakeChildWithAgent(handlers = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const seen = { initParams: null, elicitations: [] };

  const agentStream = ndJsonStream(Writable.toWeb(stdout), Readable.toWeb(stdin));
  const app = agent({ name: 'loopback-acp', version: '0.0.1' });
  app.onRequest(methods.agent.initialize, (ctx) => {
    seen.initParams = ctx.params;
    return INIT_RESPONSE;
  });
  for (const [method, handler] of Object.entries(handlers)) {
    app.onRequest(method, handler);
  }
  const agentConnection = app.connect(agentStream);

  const exitHandlers = new Set();
  const child = {
    stdin,
    stdout,
    stderr,
    killed: false,
    once(event, cb) {
      if (event === 'exit') exitHandlers.add(cb);
    },
    off(event, cb) {
      exitHandlers.delete(cb);
    },
    kill() {
      if (child.killed) return;
      child.killed = true;
      stdin.end();
      stdout.end();
      stderr.end();
      for (const cb of [...exitHandlers]) cb(null, 'SIGTERM');
      exitHandlers.clear();
    },
  };
  return { child, seen, closeAgent: () => agentConnection.close() };
}

const ELICITATION_PARAMS = {
  requestId: 7,
  elicitationId: 'login-1',
  mode: 'url',
  url: 'https://auth.example.com/device',
  message: 'Sign in to ChatGPT and enter this code: ABC-1234',
};

describe('AcpProcessClient URL elicitation', () => {
  it('advertises elicitation capabilities and answers elicitation/create requests', async () => {
    const { child, seen } = fakeChildWithAgent({
      [methods.agent.authenticate]: async (ctx) => {
        const answer = await ctx.client.request(
          methods.client.elicitation.create,
          ELICITATION_PARAMS
        );
        return { authenticated: answer.action === 'accept' };
      },
    });

    const client = AcpProcessClient.spawn({
      binary: 'codex-acp',
      args: [],
      spawnImpl: () => child,
      urlElicitation: true,
      onElicitation: async (params) => {
        seen.elicitations.push(params);
        return { action: 'accept' };
      },
    });

    try {
      const init = await client.initialize();
      expect(init.agentInfo?.name).toBe('loopback-acp');
      expect(seen.initParams?.clientCapabilities?.elicitation?.url).toEqual({});
      // Baguette can present live notices, so agents must use the structured
      // `notice` session update instead of leaking warnings into agent messages.
      expect(seen.initParams?.clientCapabilities?.session?.notices).toEqual({});

      const result = await client.authenticate('chat-gpt-device-code');
      expect(result).toEqual({ authenticated: true });
      expect(seen.elicitations).toHaveLength(1);
      expect(seen.elicitations[0].url).toBe(ELICITATION_PARAMS.url);
      expect(seen.elicitations[0].message).toContain('ABC-1234');
    } finally {
      await client.close();
    }
  });

  it('declines elicitation requests when the handler says so', async () => {
    const { child } = fakeChildWithAgent({
      [methods.agent.authenticate]: async (ctx) => {
        const answer = await ctx.client.request(
          methods.client.elicitation.create,
          ELICITATION_PARAMS
        );
        return { authenticated: answer.action === 'accept' };
      },
    });

    const client = AcpProcessClient.spawn({
      binary: 'codex-acp',
      args: [],
      spawnImpl: () => child,
      urlElicitation: true,
      onElicitation: async () => ({ action: 'decline' }),
    });

    try {
      await client.initialize();
      const result = await client.authenticate('chat-gpt-device-code');
      expect(result).toEqual({ authenticated: false });
    } finally {
      await client.close();
    }
  });
});
