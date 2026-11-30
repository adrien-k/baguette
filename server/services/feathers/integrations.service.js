import { KnexService } from '@feathersjs/knex';
import { BadRequest, NotFound } from 'feathers/errors';
import { encrypt, decrypt } from '../../lib/encrypt.js';
import { DEFAULT_PAGINATE } from '../../config.js';
import { isMockAgentSdkEnabled } from '../../../shared/mock-agent-sdk.js';
import { getMe } from '../telegram.js';
import { requireUser, requireAdmin, maskValue } from './hooks.js';

const SUPPORTED_TYPES = new Set(['telegram']);

function parsePositiveInt(value) {
  if (typeof value === 'boolean' || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function normalizeOptionalString(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

function normalizeThreadKey(threadId) {
  if (threadId === null || threadId === undefined) return '';
  return String(threadId);
}

function decryptTokenSafe(tokenEncrypted) {
  if (!tokenEncrypted) return null;
  try {
    return decrypt(tokenEncrypted);
  } catch {
    return null;
  }
}

/**
 * Parses and normalizes a global integration's `config_json` (JSON string or object).
 * Always returns the canonical shape `{ bot_username, api_base_url }`.
 */
export function parseIntegrationConfig(configJson) {
  let raw = {};
  if (typeof configJson === 'string') {
    const trimmed = configJson.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          raw = parsed;
        }
      } catch {
        raw = {};
      }
    }
  } else if (configJson && typeof configJson === 'object' && !Array.isArray(configJson)) {
    raw = configJson;
  }

  const rawApiBaseUrl = normalizeOptionalString(raw.api_base_url);

  return {
    bot_username: normalizeOptionalString(raw.bot_username),
    api_base_url: rawApiBaseUrl ? rawApiBaseUrl.replace(/\/+$/, '') : null,
  };
}

function normalizeConfigUpdate(incoming, baseConfig) {
  if (incoming === undefined) {
    return baseConfig;
  }
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    throw new BadRequest('config must be an object');
  }

  const next = { ...baseConfig };

  if ('bot_username' in incoming) {
    const val = incoming.bot_username;
    if (val === null || val === undefined || val === '') {
      next.bot_username = null;
    } else if (typeof val === 'string') {
      next.bot_username = val.trim().replace(/^@+/, '') || null;
    } else {
      throw new BadRequest('config.bot_username must be a string or null');
    }
  }

  if ('api_base_url' in incoming) {
    const rawUrl = incoming.api_base_url;
    const isEmpty =
      rawUrl === null || rawUrl === undefined || (typeof rawUrl === 'string' && !rawUrl.trim());
    if (isEmpty) {
      next.api_base_url = null;
    } else {
      if (!isMockAgentSdkEnabled()) {
        throw new BadRequest('config.api_base_url is only allowed when mock agent SDK is enabled');
      }
      if (typeof rawUrl !== 'string') {
        throw new BadRequest('config.api_base_url must be a valid http(s) URL');
      }
      let parsed;
      try {
        parsed = new URL(rawUrl.trim());
      } catch {
        throw new BadRequest('config.api_base_url must be a valid http(s) URL');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new BadRequest('config.api_base_url must use http or https');
      }
      next.api_base_url = rawUrl.trim().replace(/\/+$/, '');
    }
  }

  return next;
}

function formatIntegrationRow(row, { external, isAdmin = false }) {
  if (!row) return row;
  const decrypted =
    typeof row.token === 'string' && row.token ? row.token : decryptTokenSafe(row.token_encrypted);
  const config = parseIntegrationConfig(row.config_json ?? row.config);

  const formatted = {
    id: row.id,
    type: row.type,
    name: row.name,
    enabled: Boolean(row.enabled),
    has_token: Boolean(decrypted),
    config,
    last_update_id: row.last_update_id ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };

  if (external) {
    formatted.token_masked = isAdmin && decrypted ? maskValue(decrypted) : null;
  } else {
    formatted.token = decrypted;
  }

  return formatted;
}

/**
 * Strips sensitive credential fields before publishing integration events over SSE.
 */
export function sanitizeIntegrationForPublish(data) {
  if (!data || typeof data !== 'object') return data;
  const formatted = formatIntegrationRow(data, { external: true, isAdmin: false });
  return { ...formatted, token_masked: null };
}

/**
 * Global admin-managed messaging integrations (table: `integrations`).
 *
 * - Authenticated users can list/read global bots (without token exposure).
 * - Only admins can create, update, delete, or test bots.
 * - Internal callers (poller, MCP tools, turn-end delivery) receive decrypted `token`.
 */
class IntegrationsService extends KnexService {
  setup(app) {
    this.app = app;
  }

  get db() {
    return this.options.Model;
  }

  async _row(id) {
    const numericId = parsePositiveInt(id);
    if (numericId === null) {
      throw new NotFound('Integration not found');
    }
    const row = await this.db('integrations').where({ id: numericId }).first();
    if (!row) throw new NotFound('Integration not found');
    return row;
  }

  async find(params) {
    const query = this.db('integrations').select().orderBy('name', 'asc');
    if (params?.query?.type) {
      query.where('type', params.query.type);
    }
    if (params?.query?.enabled !== undefined) {
      query.where('enabled', params.query.enabled ? 1 : 0);
    }
    const rows = await query;
    return { data: rows, total: rows.length, limit: rows.length, skip: 0 };
  }

  async get(id) {
    return this._row(id);
  }

  async create(data) {
    const [id] = await this.db('integrations').insert(data);
    return this.db('integrations').where({ id }).first();
  }

  async patch(id, data) {
    const row = await this._row(id);
    if (Object.keys(data).length > 0) {
      await this.db('integrations').where({ id: row.id }).update(data);
    }
    return this.db('integrations').where({ id: row.id }).first();
  }

  async remove(id) {
    const row = await this._row(id);
    await this.db('integration_threads').where({ integration_id: row.id }).delete();
    await this.db('sessions').where({ integration_id: row.id }).update({ integration_id: null });
    await this.db('integrations').where({ id: row.id }).delete();
    return row;
  }

  /**
   * Verifies the stored Telegram bot token via `getMe`, caches `bot_username`
   * in `config_json`, and returns bot identity details.
   */
  async test(idOrData) {
    const rawId = idOrData && typeof idOrData === 'object' ? idOrData.id : idOrData;
    const id = parsePositiveInt(rawId);
    if (id === null) {
      throw new BadRequest('A valid integration id is required');
    }
    const row = await this._row(id);
    if (row.type !== 'telegram') {
      throw new BadRequest(`Testing is not supported for integration type "${row.type}"`);
    }

    const token = decryptTokenSafe(row.token_encrypted);
    if (!token) {
      throw new BadRequest('No Telegram bot token configured.');
    }

    const config = parseIntegrationConfig(row.config_json);
    const me = await getMe(token, { baseUrl: config.api_base_url });
    const username = normalizeOptionalString(me.username);

    if (username && username !== config.bot_username) {
      const nextConfig = { ...config, bot_username: username };
      await this.db('integrations')
        .where({ id: row.id })
        .update({
          config_json: JSON.stringify(nextConfig),
          updated_at: new Date().toISOString(),
        });
    }

    return {
      ok: true,
      bot_id: me.bot_id ?? null,
      username,
      first_name: me.first_name ?? null,
    };
  }

  // --- Internal-only helpers (not exposed in Feathers `methods`) ---

  async updateLastUpdateId(id, lastUpdateId) {
    const numericId = Number(id);
    const value = lastUpdateId == null ? null : Number(lastUpdateId);
    await this.db('integrations').where({ id: numericId }).update({
      last_update_id: value,
      updated_at: new Date().toISOString(),
    });
    return { id: numericId, last_update_id: value };
  }

  async getThreadSession(integrationId, chatId, threadId = '') {
    const row = await this.db('integration_threads')
      .where({
        integration_id: Number(integrationId),
        external_chat_id: String(chatId),
        external_thread_id: normalizeThreadKey(threadId),
      })
      .first();
    return row || null;
  }

  async setThreadSession(integrationId, chatId, threadId = '', sessionId) {
    const normalizedChatId = String(chatId);
    const normalizedThreadId = normalizeThreadKey(threadId);
    const normalizedSessionId = sessionId == null ? null : Number(sessionId);
    const now = new Date().toISOString();

    await this.db('integration_threads')
      .insert({
        integration_id: Number(integrationId),
        external_chat_id: normalizedChatId,
        external_thread_id: normalizedThreadId,
        session_id: normalizedSessionId,
        created_at: now,
        updated_at: now,
      })
      .onConflict(['integration_id', 'external_chat_id', 'external_thread_id'])
      .merge({
        session_id: normalizedSessionId,
        updated_at: now,
      });

    return this.getThreadSession(integrationId, normalizedChatId, normalizedThreadId);
  }

  async clearThreadSession(integrationId, chatId, threadId = '') {
    await this.db('integration_threads')
      .where({
        integration_id: Number(integrationId),
        external_chat_id: String(chatId),
        external_thread_id: normalizeThreadKey(threadId),
      })
      .delete();
    return true;
  }

  async findEnabledByType(type = 'telegram') {
    const rows = await this.db('integrations').where({ type, enabled: 1 }).orderBy('id', 'asc');
    return rows.map((row) => formatIntegrationRow(row, { external: false }));
  }
}

async function loadIntegrationForPatch(context) {
  context._existingIntegration = await context.service._row(context.id);
  return context;
}

function prepareIntegrationWrite(context) {
  const incoming = context.data || {};
  const isCreate = context.method === 'create';
  const data = {};

  if (isCreate) {
    const type = typeof incoming.type === 'string' ? incoming.type.trim() : '';
    if (!SUPPORTED_TYPES.has(type)) {
      throw new BadRequest('Invalid or missing integration type. Supported types: telegram');
    }
    data.type = type;

    const name = typeof incoming.name === 'string' ? incoming.name.trim() : '';
    if (!name) {
      throw new BadRequest('name is required');
    }
    data.name = name;

    const token = typeof incoming.token === 'string' ? incoming.token.trim() : '';
    if (!token) {
      throw new BadRequest('token is required');
    }
    data.token = token;

    const enabled = incoming.enabled === undefined ? true : Boolean(incoming.enabled);
    data.enabled = enabled ? 1 : 0;

    const config = normalizeConfigUpdate(incoming.config, parseIntegrationConfig({}));
    data.config_json = JSON.stringify(config);
  } else {
    if (incoming.name !== undefined) {
      const name = typeof incoming.name === 'string' ? incoming.name.trim() : '';
      if (!name) {
        throw new BadRequest('name cannot be empty');
      }
      data.name = name;
    }

    if (incoming.token !== undefined) {
      const token = typeof incoming.token === 'string' ? incoming.token.trim() : '';
      if (!token) {
        throw new BadRequest('token cannot be empty');
      }
      data.token = token;
    }

    if (incoming.enabled !== undefined) {
      data.enabled = incoming.enabled ? 1 : 0;
    }

    if (incoming.config !== undefined) {
      const existingConfig = parseIntegrationConfig(context._existingIntegration?.config_json);
      const config = normalizeConfigUpdate(incoming.config, existingConfig);
      data.config_json = JSON.stringify(config);
    }
  }

  const now = new Date().toISOString();
  if (isCreate) data.created_at = now;
  data.updated_at = now;

  context.data = data;
  return context;
}

async function ensureUniqueIntegrationName(context) {
  if (context.data.name === undefined) return context;
  const type =
    context.method === 'create'
      ? context.data.type
      : (context._existingIntegration?.type ?? 'telegram');

  const db = context.service.options.Model;
  let query = db('integrations')
    .where({ type })
    .whereRaw('LOWER(name) = ?', [context.data.name.toLowerCase()]);

  if (context.method === 'patch') {
    query = query.whereNot('id', Number(context.id));
  }

  const existing = await query.first();
  if (existing) {
    throw new BadRequest(`An integration named "${context.data.name}" already exists.`);
  }
  return context;
}

function encryptIntegrationToken(context) {
  if (context.data.token !== undefined) {
    context.data.token_encrypted = encrypt(context.data.token);
    delete context.data.token;
  }
  return context;
}

function formatIntegrationResult(context) {
  const external = Boolean(context.params.provider);
  const isAdmin = Boolean(context.params.user?.admin);
  const format = (row) => formatIntegrationRow(row, { external, isAdmin });
  const result = context.result;
  if (result?.data) {
    context.result = { ...result, data: result.data.map(format) };
  } else if (Array.isArray(result)) {
    context.result = result.map(format);
  } else if (result) {
    context.result = format(result);
  }
  return context;
}

async function syncTelegramPoller(context) {
  const id = context.result?.id ?? context.id;
  if (id == null) return context;
  const poller = context.app?.get?.('telegramPoller');
  if (typeof poller?.syncIntegration !== 'function') return context;
  try {
    await Promise.resolve(poller.syncIntegration(id)).catch(() => {});
  } catch {
    // Poller sync is best-effort and must never break CRUD.
  }
  return context;
}

const integrationsHooks = {
  before: {
    all: [requireUser],
    create: [
      requireAdmin,
      prepareIntegrationWrite,
      ensureUniqueIntegrationName,
      encryptIntegrationToken,
    ],
    patch: [
      requireAdmin,
      loadIntegrationForPatch,
      prepareIntegrationWrite,
      ensureUniqueIntegrationName,
      encryptIntegrationToken,
    ],
    remove: [requireAdmin],
    test: [requireAdmin],
  },
  after: {
    find: [formatIntegrationResult],
    get: [formatIntegrationResult],
    create: [formatIntegrationResult, syncTelegramPoller],
    patch: [formatIntegrationResult, syncTelegramPoller],
    remove: [formatIntegrationResult, syncTelegramPoller],
  },
};

export function registerIntegrationsService(app, path = 'integrations') {
  const options = {
    Model: app.get('db'),
    name: 'integrations',
    id: 'id',
    paginate: DEFAULT_PAGINATE,
  };
  const service = new IntegrationsService(options);
  service.setup(app);
  app.use(path, service, {
    methods: ['find', 'get', 'create', 'patch', 'remove', 'test'],
  });
  app.service(path).hooks(integrationsHooks);
}
