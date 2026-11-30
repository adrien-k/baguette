import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb } from '../../test-utils/db.js';
import { registerIntegrationsService } from '../feathers/integrations.service.js';
import { TelegramPoller } from '../telegram-poller.js';

const { deleteWebhookMock, getUpdatesMock, handleTelegramUpdateMock } = vi.hoisted(() => ({
  deleteWebhookMock: vi.fn(),
  getUpdatesMock: vi.fn(),
  handleTelegramUpdateMock: vi.fn(),
}));

vi.mock('../telegram.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    deleteWebhook: deleteWebhookMock,
    getUpdates: getUpdatesMock,
  };
});

vi.mock('../telegram-inbound.js', () => ({
  handleTelegramUpdate: handleTelegramUpdateMock,
}));

const db = createTestDb();

function waitForAbort(signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve([]);
      return;
    }
    signal?.addEventListener('abort', () => resolve([]), { once: true });
  });
}

async function waitUntil(predicate, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('Timed out waiting for condition');
}

let app;
let alice;
let poller;
let origDisableEnv;
let origMockEnv;

beforeEach(async () => {
  origDisableEnv = process.env.DISABLE_TELEGRAM_POLLER;
  origMockEnv = process.env.ENABLE_MOCK_AGENT;
  delete process.env.DISABLE_TELEGRAM_POLLER;
  process.env.ENABLE_MOCK_AGENT = 'true';

  deleteWebhookMock.mockReset().mockResolvedValue(true);
  getUpdatesMock.mockReset().mockImplementation((_token, { signal }) => waitForAbort(signal));
  handleTelegramUpdateMock.mockReset().mockResolvedValue({ action: 'created', session_id: 1 });

  await db('users').insert({ github_id: 201, username: 'alice', status: 'approved', admin: 1 });
  alice = await db('users').where({ username: 'alice' }).first();

  app = feathers();
  app.set('db', db);
  registerIntegrationsService(app);
  await app.setup();

  poller = new TelegramPoller(app, { pollTimeoutSec: 1, minBackoffMs: 10, maxBackoffMs: 50 });
  app.set('telegramPoller', poller);
});

afterEach(async () => {
  if (poller) {
    await poller.stop();
  }
  if (origDisableEnv === undefined) {
    delete process.env.DISABLE_TELEGRAM_POLLER;
  } else {
    process.env.DISABLE_TELEGRAM_POLLER = origDisableEnv;
  }
  if (origMockEnv === undefined) {
    delete process.env.ENABLE_MOCK_AGENT;
  } else {
    process.env.ENABLE_MOCK_AGENT = origMockEnv;
  }
});

describe('TelegramPoller', () => {
  it('polls getUpdates, persists last_update_id, invokes handleTelegramUpdate, and stops cleanly', async () => {
    const created = await app.service('integrations').create(
      {
        type: 'telegram',
        name: 'Main Bot',
        token: '111:TOKEN_A',
        enabled: true,
        config: { api_base_url: 'http://127.0.0.1:4100' },
      },
      { user: alice }
    );
    await app.service('integrations').updateLastUpdateId(created.id, 99);

    const update1 = { update_id: 100, message: { chat: { id: 10 }, text: 'hi' } };
    const update2 = { update_id: 101, message: { chat: { id: 10 }, text: 'again' } };

    let callCount = 0;
    getUpdatesMock.mockImplementation((_token, { signal }) => {
      callCount += 1;
      if (callCount === 1) return Promise.resolve([update1, update2]);
      return waitForAbort(signal);
    });

    await poller.start();

    await waitUntil(
      () =>
        handleTelegramUpdateMock.mock.calls.length === 2 && getUpdatesMock.mock.calls.length >= 2
    );

    expect(deleteWebhookMock).toHaveBeenCalledWith(
      '111:TOKEN_A',
      expect.objectContaining({ baseUrl: 'http://127.0.0.1:4100' })
    );
    expect(getUpdatesMock).toHaveBeenNthCalledWith(
      1,
      '111:TOKEN_A',
      expect.objectContaining({
        offset: 100,
        timeout: 1,
        baseUrl: 'http://127.0.0.1:4100',
      })
    );
    expect(getUpdatesMock).toHaveBeenNthCalledWith(
      2,
      '111:TOKEN_A',
      expect.objectContaining({
        offset: 102,
      })
    );

    const dbRow = await db('integrations').where({ id: created.id }).first();
    expect(dbRow.last_update_id).toBe(101);
    expect(handleTelegramUpdateMock).toHaveBeenNthCalledWith(
      1,
      app,
      expect.objectContaining({ id: created.id, token: '111:TOKEN_A' }),
      update1
    );
    expect(handleTelegramUpdateMock).toHaveBeenNthCalledWith(
      2,
      app,
      expect.objectContaining({ id: created.id, token: '111:TOKEN_A' }),
      update2
    );

    await poller.stop();
    expect(poller.loops.size).toBe(0);
  });

  it('syncIntegration starts, restarts on token/baseUrl change, and stops when disabled or removed', async () => {
    await poller.start();
    expect(poller.loops.size).toBe(0);

    // Create triggers syncIntegration via integrations service after-create hook
    const created = await app.service('integrations').create(
      {
        type: 'telegram',
        name: 'Dynamic Bot',
        token: '222:TOKEN_ONE',
        enabled: true,
      },
      { user: alice }
    );

    await waitUntil(() => getUpdatesMock.mock.calls.some(([tok]) => tok === '222:TOKEN_ONE'));
    expect(poller.loops.has(created.id)).toBe(true);
    const firstController = poller.loops.get(created.id).controller;

    // Patching token restarts the loop with the new token
    await app
      .service('integrations')
      .patch(created.id, { token: '222:TOKEN_TWO' }, { user: alice });

    await waitUntil(() => getUpdatesMock.mock.calls.some(([tok]) => tok === '222:TOKEN_TWO'));
    expect(firstController.signal.aborted).toBe(true);
    expect(poller.loops.has(created.id)).toBe(true);
    const secondController = poller.loops.get(created.id).controller;

    // Disabling stops the loop
    await app.service('integrations').patch(created.id, { enabled: false }, { user: alice });
    expect(secondController.signal.aborted).toBe(true);
    expect(poller.loops.has(created.id)).toBe(false);

    // Re-enabling starts it again
    await app.service('integrations').patch(created.id, { enabled: true }, { user: alice });
    expect(poller.loops.has(created.id)).toBe(true);
    const thirdController = poller.loops.get(created.id).controller;

    // Removing stops the loop
    await app.service('integrations').remove(created.id, { user: alice });
    expect(thirdController.signal.aborted).toBe(true);
    expect(poller.loops.has(created.id)).toBe(false);
  });

  it('recovers from transient getUpdates errors with backoff and respects DISABLE_TELEGRAM_POLLER', async () => {
    const created = await app.service('integrations').create(
      {
        type: 'telegram',
        name: 'Flaky Bot',
        token: '333:FLAKY_TOKEN',
        enabled: true,
      },
      { user: alice }
    );
    await poller.stop();

    // Respects DISABLE_TELEGRAM_POLLER
    process.env.DISABLE_TELEGRAM_POLLER = 'true';
    await poller.start();
    expect(poller.loops.size).toBe(0);

    // Re-enable and verify retry after error
    delete process.env.DISABLE_TELEGRAM_POLLER;
    getUpdatesMock.mockReset();
    let attempt = 0;
    getUpdatesMock.mockImplementation((_token, { signal }) => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new Error('network blip'));
      if (attempt === 2) {
        return Promise.resolve([{ update_id: 5, message: { chat: { id: 1 }, text: 'recovered' } }]);
      }
      return waitForAbort(signal);
    });

    await poller.start();
    await waitUntil(
      () =>
        handleTelegramUpdateMock.mock.calls.length === 1 && getUpdatesMock.mock.calls.length >= 3
    );
    expect(attempt).toBeGreaterThanOrEqual(2);

    const dbRow = await db('integrations').where({ id: created.id }).first();
    expect(dbRow.last_update_id).toBe(5);
  });

  it('does not advance last_update_id on transient handler error and succeeds on retry', async () => {
    const created = await app.service('integrations').create(
      {
        type: 'telegram',
        name: 'Retry Bot',
        token: '444:RETRY_TOKEN',
        enabled: true,
      },
      { user: alice }
    );
    await app.service('integrations').updateLastUpdateId(created.id, 9);

    const update10 = { update_id: 10, message: { chat: { id: 1 }, text: 'first' } };
    const update11 = { update_id: 11, message: { chat: { id: 1 }, text: 'second' } };
    const seenOffsets = [];

    getUpdatesMock.mockImplementation((_token, { offset, signal }) => {
      seenOffsets.push(offset);
      if (seenOffsets.length === 1) return Promise.resolve([update10, update11]);
      if (seenOffsets.length === 2) return Promise.resolve([update10, update11]);
      return waitForAbort(signal);
    });

    let sawLastUpdateIdDuringFailure = null;
    let update10Attempts = 0;
    handleTelegramUpdateMock.mockImplementation(async (_app, _integration, update) => {
      if (update.update_id === 10) {
        update10Attempts += 1;
        if (update10Attempts === 1) {
          throw new Error('transient db lock');
        }
      }
      return { action: 'created', session_id: 1 };
    });

    // Observe DB right when the second getUpdates poll begins (after attempt 1 failed)
    const origGetUpdates = getUpdatesMock.getMockImplementation();
    getUpdatesMock.mockImplementation(async (tok, opts) => {
      if (seenOffsets.length === 1) {
        const rowBeforeRetry = await db('integrations').where({ id: created.id }).first();
        sawLastUpdateIdDuringFailure = rowBeforeRetry.last_update_id;
      }
      return origGetUpdates(tok, opts);
    });

    await poller.start();

    await waitUntil(() => seenOffsets.length >= 3);

    // First poll started at offset 10; after transient failure, retry STILL polled at offset 10
    expect(seenOffsets[0]).toBe(10);
    expect(seenOffsets[1]).toBe(10);
    expect(sawLastUpdateIdDuringFailure).toBe(9);
    // After retry succeeded for 10 and processed 11, next poll advanced to 12
    expect(seenOffsets[2]).toBe(12);

    expect(update10Attempts).toBe(2);
    expect(handleTelegramUpdateMock.mock.calls.map((c) => c[2].update_id)).toEqual([10, 10, 11]);

    const dbRow = await db('integrations').where({ id: created.id }).first();
    expect(dbRow.last_update_id).toBe(11);
  });

  it('drops a poison update and advances last_update_id after maxUpdateRetries', async () => {
    await poller.stop();
    poller = new TelegramPoller(app, {
      pollTimeoutSec: 1,
      minBackoffMs: 5,
      maxBackoffMs: 20,
      maxUpdateRetries: 3,
    });
    app.set('telegramPoller', poller);

    const created = await app.service('integrations').create(
      {
        type: 'telegram',
        name: 'Poison Bot',
        token: '555:POISON_TOKEN',
        enabled: true,
      },
      { user: alice }
    );
    await app.service('integrations').updateLastUpdateId(created.id, 19);

    const poisonUpdate = { update_id: 20, message: { chat: { id: 1 }, text: 'poison' } };
    const goodUpdate = { update_id: 21, message: { chat: { id: 1 }, text: 'good' } };
    const seenOffsets = [];

    getUpdatesMock.mockImplementation((_token, { offset, signal }) => {
      seenOffsets.push(offset);
      if (seenOffsets.length <= 3) return Promise.resolve([poisonUpdate, goodUpdate]);
      return waitForAbort(signal);
    });

    let poisonAttempts = 0;
    let goodAttempts = 0;
    handleTelegramUpdateMock.mockImplementation(async (_app, _integration, update) => {
      if (update.update_id === 20) {
        poisonAttempts += 1;
        throw new Error('permanent parse failure');
      }
      if (update.update_id === 21) {
        goodAttempts += 1;
      }
      return { action: 'created', session_id: 1 };
    });

    await poller.start();

    await waitUntil(() => seenOffsets.length >= 4);

    // Retried at offset 20 until 3rd attempt dropped it, then processed 21 and moved to offset 22
    expect(seenOffsets.slice(0, 4)).toEqual([20, 20, 20, 22]);
    expect(poisonAttempts).toBe(3);
    expect(goodAttempts).toBe(1);

    const dbRow = await db('integrations').where({ id: created.id }).first();
    expect(dbRow.last_update_id).toBe(21);
  });

  it('does not advance last_update_id past unhandled updates when integration is disabled mid-batch', async () => {
    const created = await app.service('integrations').create(
      {
        type: 'telegram',
        name: 'Disable Mid-Batch Bot',
        token: '666:DISABLE_TOKEN',
        enabled: true,
      },
      { user: alice }
    );
    await app.service('integrations').updateLastUpdateId(created.id, 49);

    const update50 = { update_id: 50, message: { chat: { id: 1 }, text: 'handled' } };
    const update51 = { update_id: 51, message: { chat: { id: 1 }, text: 'unhandled' } };

    let pollCount = 0;
    getUpdatesMock.mockImplementation((_token, { signal }) => {
      pollCount += 1;
      if (pollCount === 1) return Promise.resolve([update50, update51]);
      return waitForAbort(signal);
    });

    handleTelegramUpdateMock.mockImplementation(async (_app, _integration, update) => {
      if (update.update_id === 50) {
        // Disable directly in DB mid-batch before update51 is processed
        await db('integrations').where({ id: created.id }).update({ enabled: 0 });
      }
      return { action: 'created', session_id: 1 };
    });

    await poller.start();

    // Wait until the polling loop exits after seeing enabled=false before update51
    await waitUntil(() => !poller.loops.has(created.id));

    expect(handleTelegramUpdateMock).toHaveBeenCalledTimes(1);
    expect(handleTelegramUpdateMock.mock.calls[0][2].update_id).toBe(50);

    const dbRow = await db('integrations').where({ id: created.id }).first();
    expect(dbRow.last_update_id).toBe(50);
  });
});
