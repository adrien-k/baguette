import { describe, expect, it } from 'vitest';
import { PassThrough, Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream } from '@agentclientprotocol/sdk/unstable';
import {
  AcpProcessClient,
  agentAdvertisesClientSystemPrompt,
  buildAcpClientSystemPrompt,
  buildSystemPromptMeta,
} from '../acp-client.ts';

function fakeChildWithAgent({ initResponse, handlers = {} } = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const seen = { sessionNew: null, sessionResume: null };

  const agentStream = ndJsonStream(Writable.toWeb(stdout), Readable.toWeb(stdin));
  const app = agent({ name: 'loopback-acp', version: '0.0.1' });
  app.onRequest(methods.agent.initialize, () => initResponse);
  app.onRequest(methods.agent.session.new, (ctx) => {
    seen.sessionNew = ctx.params;
    return { sessionId: 'sess-1' };
  });
  app.onRequest(methods.agent.session.resume, (ctx) => {
    seen.sessionResume = ctx.params;
    return { sessionId: ctx.params.sessionId };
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

describe('ACP client system prompt helpers', () => {
  it('detects v1 and v2 capability advertisements', () => {
    expect(agentAdvertisesClientSystemPrompt(null)).toBe(false);
    expect(agentAdvertisesClientSystemPrompt({ protocolVersion: 1 })).toBe(false);
    expect(
      agentAdvertisesClientSystemPrompt({
        agentCapabilities: { sessionCapabilities: { systemPrompt: null } },
      })
    ).toBe(false);
    expect(
      agentAdvertisesClientSystemPrompt({
        agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
      })
    ).toBe(true);
    expect(
      agentAdvertisesClientSystemPrompt({
        capabilities: { session: { systemPrompt: {} } },
      })
    ).toBe(true);
  });

  it('builds append-mode ACP systemPrompt and vendor _meta', () => {
    expect(buildAcpClientSystemPrompt('  extra rules  ')).toEqual({
      mode: 'append',
      content: [{ type: 'text', text: 'extra rules' }],
    });
    expect(buildAcpClientSystemPrompt('   ')).toBeUndefined();
    expect(buildSystemPromptMeta('Follow rules.', 'codex')).toEqual({
      codex: { systemPrompt: { append: 'Follow rules.' } },
    });
  });
});

describe('AcpProcessClient systemPrompt on session lifecycle', () => {
  it('sends first-class systemPrompt when the agent advertised the capability', async () => {
    const { child, seen } = fakeChildWithAgent({
      initResponse: {
        protocolVersion: 1,
        agentInfo: { name: 'codex-acp', version: '0.0.1' },
        agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
      },
    });
    const client = AcpProcessClient.spawn({
      binary: 'codex-acp',
      args: [],
      spawnImpl: () => child,
      systemPromptMetaKey: 'codex',
    });

    try {
      await client.initialize();
      await client.newSession({
        cwd: '/tmp/wt',
        systemPromptAppend: 'Baguette builder instructions',
      });
      await client.resumeSession({
        sessionId: 'sess-1',
        cwd: '/tmp/wt',
        systemPromptAppend: 'Baguette builder instructions',
      });

      const expectedPrompt = {
        mode: 'append',
        content: [{ type: 'text', text: 'Baguette builder instructions' }],
      };
      expect(seen.sessionNew.systemPrompt).toEqual(expectedPrompt);
      expect(seen.sessionNew._meta).toEqual({
        codex: { systemPrompt: { append: 'Baguette builder instructions' } },
      });
      expect(seen.sessionResume.systemPrompt).toEqual(expectedPrompt);
    } finally {
      await client.close();
    }
  });

  it('omits first-class systemPrompt when the agent did not advertise it', async () => {
    const { child, seen } = fakeChildWithAgent({
      initResponse: {
        protocolVersion: 1,
        agentInfo: { name: 'loopback-acp', version: '0.0.1' },
        agentCapabilities: {},
      },
    });
    const client = AcpProcessClient.spawn({
      binary: 'agy',
      args: [],
      spawnImpl: () => child,
      systemPromptMetaKey: 'antigravity',
    });

    try {
      await client.initialize();
      await client.newSession({
        cwd: '/tmp/wt',
        systemPromptAppend: 'Follow rules.',
      });

      expect(seen.sessionNew.systemPrompt).toBeUndefined();
      expect(seen.sessionNew._meta).toEqual({
        antigravity: { systemPrompt: { append: 'Follow rules.' } },
      });
    } finally {
      await client.close();
    }
  });
});
