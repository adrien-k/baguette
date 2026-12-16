import { describe, it, expect, beforeEach, vi } from 'vitest';
import { feathers } from 'feathers';
import fs from 'node:fs';
import { createTestDb } from '../../test-utils/db.js';
import { insertTestAgentConfig } from '../../test-utils/agent-configs.js';
import {
  registerCodexLoginService,
  extractUserCode,
} from '../../agent-sdks/codex/codex-login.service.js';
import { requirePublicService } from '../feathers/public-services.js';
import { codexHomeForUser } from '../../agent-sdks/codex/env.js';

const spawnMock = vi.fn();

vi.mock('../../agent-sdks/acp/acp-client.ts', () => ({
  AcpProcessClient: { spawn: (...args) => spawnMock(...args) },
}));

function makeFakeClient() {
  const pending = [];
  return {
    pending,
    initialize: vi.fn(async () => ({})),
    authenticate: vi.fn(
      (methodId, options = {}) =>
        new Promise((resolve, reject) => {
          const entry = { methodId, options, resolve, reject };
          pending.push(entry);
          if (options.cancellationSignal) {
            const onAbort = () =>
              reject(Object.assign(new Error('Cancelled'), { code: 'CANCELLED' }));
            if (options.cancellationSignal.aborted) onAbort();
            else options.cancellationSignal.addEventListener('abort', onAbort, { once: true });
          }
        })
    ),
    close: vi.fn(async () => {}),
  };
}

const ELICITATION = {
  requestId: 7,
  elicitationId: 'login-1',
  mode: 'url',
  url: 'https://auth.openai.com/codex/device',
  message: 'Sign in to ChatGPT and enter this code: XLV8-U8N7O',
};

/** Start resolves its config async before spawning; wait for the spawn call. */
async function waitForSpawn() {
  return vi.waitFor(() => {
    if (spawnMock.mock.calls.length === 0) throw new Error('spawn not called yet');
    return spawnMock.mock.calls[spawnMock.mock.calls.length - 1][0];
  });
}

const db = createTestDb();
const params = (user) => ({ provider: 'rest', user });

let app;
let alice;
let bob;

beforeEach(async () => {
  spawnMock.mockReset();
  spawnMock.mockImplementation(() => makeFakeClient());
  await db('users').insert([
    { github_id: 1, username: 'alice', status: 'approved' },
    { github_id: 2, username: 'bob', status: 'approved' },
  ]);
  alice = await db('users').where({ username: 'alice' }).first();
  bob = await db('users').where({ username: 'bob' }).first();
  app = feathers();
  app.set('db', db);
  registerCodexLoginService(app);
  await app.setup();
});

describe('codex-login service', () => {
  it('is declared in PUBLIC_SERVICES', () => {
    const context = { params: { provider: 'rest' }, path: 'codex-login' };
    expect(requirePublicService(context)).toBe(context);
  });

  it('extractUserCode reads the device code from the elicitation message', () => {
    expect(extractUserCode(ELICITATION.message)).toBe('XLV8-U8N7O');
    expect(extractUserCode('no code here')).toBeNull();
    expect(extractUserCode(null)).toBeNull();
  });

  it('start surfaces the verification URL and user code from elicitation', async () => {
    const svc = app.service('codex-login');
    const startPromise = svc.start({ sdk: 'codex' }, params(alice));
    const opts = await waitForSpawn();
    await opts.onElicitation(ELICITATION);
    const result = await startPromise;

    expect(result.login_id).toBeTruthy();
    expect(result.verification_url).toBe(ELICITATION.url);
    expect(result.user_code).toBe('XLV8-U8N7O');
    expect(result.already_authenticated).toBe(false);
    expect(result.status).toBe('pending');

    const env = opts.env;
    expect(env.CODEX_HOME).toBe(codexHomeForUser(alice.id));
    expect(fs.existsSync(env.CODEX_HOME)).toBe(true);
    expect(env.NO_BROWSER).toBe('1');
  });

  it('reports already_authenticated when the adapter resolves without elicitation', async () => {
    spawnMock.mockImplementation(() => {
      const fake = makeFakeClient();
      fake.authenticate.mockImplementation(async () => true);
      return fake;
    });
    const result = await app.service('codex-login').start({ sdk: 'codex' }, params(alice));
    expect(result.already_authenticated).toBe(true);
    expect(result.verification_url).toBeNull();
    const status = await app
      .service('codex-login')
      .status({ login_id: result.login_id }, params(alice));
    expect(status.status).toBe('already_authenticated');
  });

  it('transitions to completed when authenticate resolves after the elicitation', async () => {
    const svc = app.service('codex-login');
    const startPromise = svc.start({ sdk: 'codex' }, params(alice));
    const opts = await waitForSpawn();
    await opts.onElicitation(ELICITATION);
    const result = await startPromise;

    const fake = spawnMock.mock.results[0].value;
    await fake.pending[0].resolve(true);
    await vi.waitFor(async () => {
      const status = await svc.status({ login_id: result.login_id }, params(alice));
      expect(status.status).toBe('completed');
    });
    expect(fake.close).toHaveBeenCalled();
  });

  it('cancel aborts a pending login and marks it cancelled', async () => {
    const svc = app.service('codex-login');
    const startPromise = svc.start({ sdk: 'codex' }, params(alice));
    const opts = await waitForSpawn();
    await opts.onElicitation(ELICITATION);
    const result = await startPromise;

    const fake = spawnMock.mock.results[0].value;
    const cancelled = await svc.cancel({ login_id: result.login_id }, params(alice));
    expect(cancelled.status).toBe('cancelled');
    expect(fake.pending[0].options.cancellationSignal.aborted).toBe(true);
    const status = await svc.status({ login_id: result.login_id }, params(alice));
    expect(status.status).toBe('cancelled');
  });

  it('scopes logins to the owning user and rejects unknown ids', async () => {
    const svc = app.service('codex-login');
    const startPromise = svc.start({ sdk: 'codex' }, params(alice));
    const opts = await waitForSpawn();
    await opts.onElicitation(ELICITATION);
    const result = await startPromise;

    await expect(svc.status({ login_id: result.login_id }, params(bob))).rejects.toThrow(
      'No ChatGPT sign-in found for this account'
    );
    await expect(svc.status({ login_id: 'nope' }, params(alice))).rejects.toThrow(
      'No ChatGPT sign-in found for this account'
    );
  });

  it('reuses the active login for the same config instead of spawning twice', async () => {
    const svc = app.service('codex-login');
    const startPromise = svc.start({ sdk: 'codex' }, params(alice));
    const opts = await waitForSpawn();
    await opts.onElicitation(ELICITATION);
    const first = await startPromise;
    const second = await svc.start({ sdk: 'codex' }, params(alice));
    expect(second.login_id).toBe(first.login_id);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('loads a saved config for the owner and rejects other sdks', async () => {
    const configId = await insertTestAgentConfig(db, alice.id, {
      sdk: 'codex',
      apiKey: null,
      label: 'Codex',
    });
    const startPromise = app.service('codex-login').start({ id: configId }, params(alice));
    const opts = await waitForSpawn();
    await opts.onElicitation(ELICITATION);
    const started = await startPromise;
    expect(started.status).toBe('pending');
    expect(spawnMock).toHaveBeenCalledTimes(1);

    await expect(app.service('codex-login').start({ id: 999999 }, params(alice))).rejects.toThrow(
      'Agent configuration not found'
    );
    await expect(
      app.service('codex-login').start({ sdk: 'claude' }, params(alice))
    ).rejects.toThrow('ChatGPT sign-in is only available for Codex agent configurations');
  });

  it('rejects start() when initialize or authenticate fails before elicitation', async () => {
    spawnMock.mockImplementation(() => {
      const fake = makeFakeClient();
      fake.initialize.mockRejectedValue(new Error('codex-acp exited with code 1'));
      return fake;
    });

    await expect(app.service('codex-login').start({ sdk: 'codex' }, params(alice))).rejects.toThrow(
      'codex-acp exited with code 1'
    );
  });

  it('rejects start() without unhandled rejection when AcpProcessClient.spawn throws synchronously', async () => {
    spawnMock.mockImplementation(() => {
      throw new Error('ENOENT: codex-acp not found');
    });

    await expect(app.service('codex-login').start({ sdk: 'codex' }, params(alice))).rejects.toThrow(
      'ENOENT: codex-acp not found'
    );
  });
});
