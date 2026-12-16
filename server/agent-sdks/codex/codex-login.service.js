import crypto from 'node:crypto';
import os from 'node:os';
import { BadRequest, NotFound } from 'feathers/errors';
import { requireUser } from '../../services/feathers/hooks.js';
import { AcpProcessClient } from '../acp/acp-client.ts';
import { decryptAgentConfigRow } from '../../services/agent-config-env.js';
import {
  applyCredentialOverridesToConfig,
  draftAgentConfigForConnectivityTest,
} from '../../services/agent-config-credential-overrides.js';
import { buildCodexEnv, extraEnvFromConfig, resolveCodexAcpBinary } from './env.js';
import { CODEX_ACP_DEVICE_CODE_AUTH_METHOD, CODEX_AGENT_SDK_KEY } from './meta.js';

/** How long `start` waits for the adapter to surface the sign-in URL. */
const ELICITATION_TIMEOUT_MS = 45_000;
/** How long the device-code login may run before the service gives up. */
const LOGIN_TIMEOUT_MS = 10 * 60_000;
/** Terminal records are kept so a final `status` poll sees the outcome. */
const CLEANUP_AFTER_MS = 5 * 60_000;

/** Extract the device code from the adapter's elicitation message. */
export function extractUserCode(message) {
  const match = /enter this code[:\s]+([A-Za-z0-9-]+)/i.exec(String(message ?? ''));
  return match ? match[1] : null;
}

function isTerminalStatus(status) {
  return (
    status === 'completed' ||
    status === 'already_authenticated' ||
    status === 'failed' ||
    status === 'cancelled'
  );
}

/**
 * In-memory ChatGPT device-code login runs for the Codex SDK.
 * Each login spawns a short-lived `codex-acp` subprocess; the ACP
 * `authenticate('chat-gpt-device-code')` request surfaces the verification URL
 * through `elicitation/create` and resolves once the user completes sign-in.
 * Login state is written to the per-user `CODEX_HOME` by the adapter.
 */
export class CodexLoginService {
  constructor(options = {}) {
    this.options = options;
    /** Plugin key this login flow is allowed to run for (Codex). */
    this.sdkKey = options.sdkKey ?? CODEX_AGENT_SDK_KEY;
    /** @type {Map<string, object>} */
    this.logins = new Map();
  }

  setup(app) {
    this.app = app;
  }

  /** Owned decrypted config for a saved id, or an ephemeral draft shape. */
  async resolveConfig(data, params) {
    const userId = params.user?.id;
    const body = data ?? {};
    const overrides = body.credential_overrides ?? {};
    if (body.id != null && body.id !== '') {
      const knex = this.app.get('db');
      const row = await knex('agent_configs')
        .where({ id: Number(body.id), user_id: userId })
        .first();
      if (!row || row.deleted_at) throw new NotFound('Agent configuration not found');
      return applyCredentialOverridesToConfig(decryptAgentConfigRow(row), overrides);
    }
    const sdk = String(body.sdk || 'codex');
    return draftAgentConfigForConnectivityTest(sdk, overrides);
  }

  _recordView(record) {
    return {
      login_id: record.id,
      status: record.status,
      verification_url: record.verification_url,
      user_code: record.user_code,
      message: record.message,
      error: record.error,
    };
  }

  _ownedRecord(loginId, params) {
    const record = this.logins.get(String(loginId ?? ''));
    if (!record || record.userId !== params.user?.id) {
      throw new NotFound('No ChatGPT sign-in found for this account');
    }
    return record;
  }

  _setStatus(record, status, { error = null } = {}) {
    record.status = status;
    if (error) record.error = error;
    if (isTerminalStatus(status)) this._scheduleCleanup(record);
    this._notifyStart(record);
  }

  _scheduleCleanup(record) {
    if (record.cleanupTimer) return;
    record.cleanupTimer = setTimeout(() => {
      record.cleanupTimer = null;
      this._teardownClient(record);
      this.logins.delete(record.id);
    }, CLEANUP_AFTER_MS);
    if (typeof record.cleanupTimer.unref === 'function') record.cleanupTimer.unref();
  }

  _teardownClient(record) {
    if (record.timeoutTimer) {
      clearTimeout(record.timeoutTimer);
      record.timeoutTimer = null;
    }
    const client = record.client;
    record.client = null;
    if (client) void client.close().catch(() => {});
  }

  _fail(record, error) {
    this._teardownClient(record);
    if (!isTerminalStatus(record.status)) {
      this._setStatus(record, 'failed', { error: error?.message ?? String(error) });
    }
  }

  /**
   * Start a ChatGPT device-code login. Resolves once the sign-in URL is
   * available, or immediately when the user is already signed in.
   */
  async start(data, params) {
    const user = params.user;
    if (!user?.id) throw new BadRequest('Not authenticated');

    const config = await this.resolveConfig(data, params);
    if (config.sdk !== this.sdkKey) {
      throw new BadRequest('ChatGPT sign-in is only available for Codex agent configurations');
    }

    const activeKey = `${user.id}:${config.id ?? 'draft'}`;
    for (const existing of this.logins.values()) {
      if (existing.activeKey === activeKey && !isTerminalStatus(existing.status)) {
        return this._recordView(existing);
      }
    }

    const extraEnv = extraEnvFromConfig(config);
    const binary = resolveCodexAcpBinary(extraEnv);
    const env = buildCodexEnv(config, user);

    const record = {
      id: crypto.randomUUID(),
      userId: user.id,
      activeKey,
      configId: config.id ?? null,
      status: 'starting',
      verification_url: null,
      user_code: null,
      message: null,
      error: null,
      client: null,
      controller: new AbortController(),
      sawElicitation: false,
      startWaiter: null,
      timeoutTimer: null,
      cleanupTimer: null,
    };
    this.logins.set(record.id, record);

    this._run(record, config, binary, env);

    const urlArrived = await this._waitStart(record);
    return {
      ...this._recordView(record),
      already_authenticated: urlArrived === 'authenticated',
    };
  }

  _resolveStart(record, resolve, reject) {
    if (record.status === 'failed' || record.status === 'cancelled') {
      reject(new Error(record.error ?? 'ChatGPT sign-in failed'));
      return;
    }
    resolve(record.sawElicitation || record.verification_url ? 'url' : 'authenticated');
  }

  /** Wait for the elicitation or an immediate login; resolves with 'url' | 'authenticated'. */
  _waitStart(record) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (record.startWaiter) record.startWaiter = null;
        if (isTerminalStatus(record.status)) {
          reject(new Error(record.error ?? 'ChatGPT sign-in failed before showing a code'));
          return;
        }
        record.status = 'failed';
        record.error = 'The Codex adapter did not provide a sign-in URL';
        this._teardownClient(record);
        reject(new Error(record.error));
      }, ELICITATION_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();
      record.startWaiter = {
        timer,
        resolve: () => this._resolveStart(record, resolve, reject),
      };
      if (isTerminalStatus(record.status) || record.verification_url) {
        record.startWaiter = null;
        clearTimeout(timer);
        this._resolveStart(record, resolve, reject);
      }
    });
  }

  async _run(record, config, binary, env) {
    try {
      const client = AcpProcessClient.spawn({
        binary,
        args: [],
        cwd: os.tmpdir(),
        env,
        urlElicitation: true,
        onElicitation: async (elicitationParams) => {
          const url = typeof elicitationParams?.url === 'string' ? elicitationParams.url : null;
          if (!url) return { action: 'decline' };
          const message =
            typeof elicitationParams.message === 'string' ? elicitationParams.message : '';
          record.sawElicitation = true;
          record.verification_url = url;
          record.user_code = extractUserCode(message);
          record.message = message || null;
          if (record.status === 'starting') record.status = 'pending';
          this._notifyStart(record);
          return { action: 'accept' };
        },
      });
      record.client = client;

      record.timeoutTimer = setTimeout(() => {
        record.controller.abort();
        this._fail(record, new Error('ChatGPT sign-in timed out after 10 minutes'));
      }, LOGIN_TIMEOUT_MS);
      if (typeof record.timeoutTimer.unref === 'function') record.timeoutTimer.unref();

      await client.initialize();
      await client.authenticate(CODEX_ACP_DEVICE_CODE_AUTH_METHOD, {
        cancellationSignal: record.controller.signal,
        stopWaitingOnCancel: true,
      });
      if (record.status === 'starting') {
        this._setStatus(record, 'already_authenticated');
      } else {
        this._setStatus(record, 'completed');
      }
      this._teardownClient(record);
    } catch (err) {
      this._fail(record, err);
    }
  }

  _notifyStart(record) {
    if (record.startWaiter) {
      const waiter = record.startWaiter;
      record.startWaiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  /** Poll the login state. */
  async status(data, params) {
    const record = this._ownedRecord(data?.login_id ?? data?.id, params);
    return this._recordView(record);
  }

  /** Abort a running sign-in. */
  async cancel(data, params) {
    const record = this._ownedRecord(data?.login_id ?? data?.id, params);
    if (!isTerminalStatus(record.status)) {
      record.controller.abort();
      this._setStatus(record, 'cancelled');
      this._teardownClient(record);
    }
    return this._recordView(record);
  }
}

const codexLoginHooks = {
  before: {
    all: [requireUser],
  },
};

export function registerCodexLoginService(app, path = 'codex-login') {
  const service = new CodexLoginService({ sdkKey: CODEX_AGENT_SDK_KEY });
  service.setup(app);
  app.use(path, service, { methods: ['start', 'status', 'cancel'] });
  app.service(path).hooks(codexLoginHooks);
}
