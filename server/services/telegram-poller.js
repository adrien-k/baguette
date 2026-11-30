/**
 * Background Telegram Bot API long-poller.
 *
 * Maintains one abortable polling loop per enabled Telegram integration and
 * delegates each incoming update to `handleTelegramUpdate`.
 */
import logger from '../logger.js';
import { getTelegramPollTimeoutSec } from '../config.js';
import { deleteWebhook, getUpdates } from './telegram.js';
import { handleTelegramUpdate } from './telegram-inbound.js';

function isPollerDisabled() {
  return (
    process.env.DISABLE_TELEGRAM_POLLER === 'true' || process.env.DISABLE_TELEGRAM_POLLER === '1'
  );
}

function buildLoopKey(integration) {
  const token = integration?.token ?? '';
  const baseUrl = integration?.config?.api_base_url ?? '';
  return `${token}::${baseUrl}`;
}

function abortableSleep(ms, signal) {
  if (signal?.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class TelegramPoller {
  constructor(
    app,
    { pollTimeoutSec, minBackoffMs = 1000, maxBackoffMs = 30000, maxUpdateRetries = 3 } = {}
  ) {
    this.app = app;
    this.pollTimeoutSec = pollTimeoutSec;
    this.minBackoffMs = minBackoffMs;
    this.maxBackoffMs = maxBackoffMs;
    this.maxUpdateRetries = Math.max(1, Number(maxUpdateRetries) || 3);
    /** @type {Map<number, { controller: AbortController, promise: Promise<void>, key: string }>} */
    this.loops = new Map();
    this.started = false;
    this.stopped = false;
  }

  async start() {
    if (isPollerDisabled()) {
      logger.info('Telegram poller disabled via DISABLE_TELEGRAM_POLLER');
      return;
    }
    this.stopped = false;
    this.started = true;
    const integrations = await this.app.service('integrations').findEnabledByType('telegram');
    if (this.stopped) return;
    for (const integration of integrations) {
      if (!integration?.token) continue;
      this._startLoop(integration);
    }
    logger.info({ count: this.loops.size }, 'Telegram poller started');
  }

  async stop() {
    this.stopped = true;
    this.started = false;
    const entries = [...this.loops.values()];
    this.loops.clear();
    for (const entry of entries) {
      entry.controller.abort();
    }
    await Promise.allSettled(entries.map((entry) => entry.promise));
  }

  async syncIntegration(integrationId) {
    const id = Number(integrationId);
    if (!Number.isInteger(id) || id <= 0) return;

    if (!this.started || this.stopped || isPollerDisabled()) {
      await this._stopLoop(id);
      return;
    }

    let integration = null;
    try {
      integration = await this.app.service('integrations').get(id, {});
    } catch {
      integration = null;
    }

    const shouldRun = Boolean(
      integration && integration.enabled && integration.type === 'telegram' && integration.token
    );
    if (!shouldRun) {
      await this._stopLoop(id);
      return;
    }

    const nextKey = buildLoopKey(integration);
    const existing = this.loops.get(id);
    if (existing && existing.key === nextKey) {
      return;
    }

    if (existing) {
      await this._stopLoop(id);
    }

    if (!this.stopped) {
      this._startLoop(integration);
    }
  }

  _startLoop(integration) {
    const id = Number(integration.id);
    const key = buildLoopKey(integration);
    const existing = this.loops.get(id);
    if (existing && existing.key === key) return;
    if (existing) {
      existing.controller.abort();
      this.loops.delete(id);
    }

    const controller = new AbortController();
    const promise = this._runLoop(integration, controller.signal).finally(() => {
      if (this.loops.get(id)?.controller === controller) {
        this.loops.delete(id);
      }
    });
    this.loops.set(id, { controller, promise, key });
  }

  async _stopLoop(id) {
    const existing = this.loops.get(id);
    if (!existing) return;
    this.loops.delete(id);
    existing.controller.abort();
    await existing.promise.catch(() => {});
  }

  async _runLoop(initialIntegration, signal) {
    const integrationsService = this.app.service('integrations');
    const integrationId = Number(initialIntegration.id);
    const token = initialIntegration.token;
    const baseUrl = initialIntegration.config?.api_base_url ?? undefined;

    try {
      await deleteWebhook(token, { baseUrl, signal });
    } catch (err) {
      if (signal.aborted || this.stopped) return;
      logger.warn(
        { integrationId, err: err?.message },
        'Telegram deleteWebhook failed before polling; continuing'
      );
    }

    let offset =
      initialIntegration.last_update_id != null
        ? Number(initialIntegration.last_update_id) + 1
        : undefined;
    let backoffMs = this.minBackoffMs;
    const updateFailures = new Map();

    const acknowledgeUpdate = async (updateId) => {
      if (updateId == null) return;
      offset = Number(updateId) + 1;
      try {
        await integrationsService.updateLastUpdateId(integrationId, updateId);
      } catch (err) {
        logger.warn(
          { integrationId, updateId, err: err?.message },
          'Failed to persist Telegram last_update_id'
        );
      }
    };

    while (!signal.aborted && !this.stopped) {
      try {
        const timeout = this.pollTimeoutSec ?? getTelegramPollTimeoutSec();
        const updates = await getUpdates(token, { offset, timeout, signal, baseUrl });
        backoffMs = this.minBackoffMs;

        if (signal.aborted || this.stopped) break;

        for (const update of updates) {
          if (signal.aborted || this.stopped) break;

          let freshIntegration = null;
          try {
            freshIntegration = await integrationsService.get(integrationId, {});
          } catch (err) {
            logger.warn(
              { integrationId, err: err?.message },
              'Failed to reload Telegram integration before handling update'
            );
          }

          if (
            !freshIntegration ||
            !freshIntegration.enabled ||
            freshIntegration.type !== 'telegram'
          ) {
            return;
          }

          const updateId = update?.update_id ?? null;

          try {
            await handleTelegramUpdate(this.app, freshIntegration, update);
          } catch (err) {
            if (signal.aborted || this.stopped) break;

            if (updateId == null) {
              logger.error(
                { integrationId, err: err?.message },
                'Failed to handle Telegram update without update_id'
              );
              continue;
            }

            const attempts = (updateFailures.get(updateId) ?? 0) + 1;
            if (attempts < this.maxUpdateRetries) {
              updateFailures.set(updateId, attempts);
              const waitMs = Math.min(
                this.maxBackoffMs,
                Math.max(this.minBackoffMs, this.minBackoffMs * 2 ** (attempts - 1))
              );
              logger.warn(
                {
                  integrationId,
                  updateId,
                  attempts,
                  maxUpdateRetries: this.maxUpdateRetries,
                  waitMs,
                  err: err?.message,
                },
                'Failed to handle Telegram update; retrying on next poll'
              );
              await abortableSleep(waitMs, signal);
              break;
            }

            updateFailures.delete(updateId);
            logger.error(
              { integrationId, updateId, attempts, err: err?.message },
              'Dropping poison Telegram update after max retries'
            );
            await acknowledgeUpdate(updateId);
            continue;
          }

          if (updateId != null) {
            updateFailures.delete(updateId);
            await acknowledgeUpdate(updateId);
          }
        }
      } catch (err) {
        if (signal.aborted || this.stopped || err?.name === 'AbortError') {
          break;
        }

        let waitMs = backoffMs;
        if (
          err?.retryAfter != null &&
          Number.isFinite(Number(err.retryAfter)) &&
          Number(err.retryAfter) > 0
        ) {
          waitMs = Number(err.retryAfter) * 1000;
        } else {
          backoffMs = Math.min(this.maxBackoffMs, Math.max(this.minBackoffMs, backoffMs * 2));
        }

        logger.warn(
          { integrationId, waitMs, err: err?.message },
          'Telegram getUpdates failed; waiting before retry'
        );
        await abortableSleep(waitMs, signal);
      }
    }
  }
}
