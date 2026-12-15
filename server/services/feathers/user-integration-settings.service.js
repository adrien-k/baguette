import { BadRequest, Forbidden, NotFound } from 'feathers/errors';
import { requireUser } from './hooks.js';

function parsePositiveInt(value) {
  if (typeof value === 'boolean' || value === null || value === '' || value === undefined) {
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function normalizeDefaultChatId(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new BadRequest('default_chat_id must be a string or null');
  }
  const trimmed = String(value).trim();
  return trimmed || null;
}

function normalizeAllowedRepoIds(value) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    throw new BadRequest('allowed_repo_ids must be an array of repo IDs or null');
  }
  const seen = new Set();
  for (const item of value) {
    const id = parsePositiveInt(item);
    if (id === null) {
      throw new BadRequest('allowed_repo_ids must contain positive integer repo IDs');
    }
    seen.add(id);
  }
  return [...seen];
}

function parseJsonSafe(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function formatUserIntegrationSettingsRow(row, userId = null, integrationId = null) {
  if (!row) {
    return {
      id: null,
      user_id: userId != null ? Number(userId) : null,
      integration_id: integrationId != null ? Number(integrationId) : null,
      default_chat_id: null,
      allowed_repo_ids: null,
      created_at: null,
      updated_at: null,
    };
  }
  const parsedRepos = parseJsonSafe(row.allowed_repo_ids_json);
  const allowedRepoIds = Array.isArray(parsedRepos)
    ? parsedRepos.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : null;

  return {
    id: row.id,
    user_id: Number(row.user_id),
    integration_id: Number(row.integration_id),
    default_chat_id: row.default_chat_id ?? null,
    allowed_repo_ids: allowedRepoIds,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

function resolveTargetUserId(params, fallbackUserId = null) {
  const authedId = params?.user?.id;
  if (params?.provider) {
    if (!authedId) throw new Forbidden('Not authenticated');
    return Number(authedId);
  }
  const resolved = authedId ?? fallbackUserId ?? params?.query?.user_id;
  const parsed = parsePositiveInt(resolved);
  if (parsed === null) {
    throw new BadRequest('user_id is required');
  }
  return parsed;
}

class UserIntegrationSettingsService {
  constructor(options) {
    this.options = options;
  }

  get db() {
    return this.options.Model;
  }

  async find(params) {
    const userId = resolveTargetUserId(params);
    const query = this.db('user_integration_settings').where({ user_id: userId });
    if (params?.query?.integration_id != null) {
      const integrationId = parsePositiveInt(params.query.integration_id);
      if (integrationId === null) throw new BadRequest('Invalid integration_id');
      query.where({ integration_id: integrationId });
    }
    const rows = await query.orderBy('integration_id', 'asc');
    const data = rows.map((row) => formatUserIntegrationSettingsRow(row));
    return { data, total: data.length, limit: data.length, skip: 0 };
  }

  async get(id, params) {
    const userId = resolveTargetUserId(params);
    const integrationId = parsePositiveInt(id);
    if (integrationId === null) throw new BadRequest('Invalid integration_id');
    const row = await this.db('user_integration_settings')
      .where({ user_id: userId, integration_id: integrationId })
      .first();
    return formatUserIntegrationSettingsRow(row, userId, integrationId);
  }

  async patch(id, data, params) {
    const userId = resolveTargetUserId(params, data?.user_id);
    const integrationId = parsePositiveInt(id);
    if (integrationId === null) throw new BadRequest('Invalid integration_id');

    const integration = await this.db('integrations').where({ id: integrationId }).first('id');
    if (!integration) {
      throw new NotFound('Integration not found');
    }

    const incoming = data && typeof data === 'object' ? data : {};
    const existing = await this.db('user_integration_settings')
      .where({ user_id: userId, integration_id: integrationId })
      .first();
    const current = formatUserIntegrationSettingsRow(existing, userId, integrationId);

    const nextDefaultChatId =
      'default_chat_id' in incoming
        ? normalizeDefaultChatId(incoming.default_chat_id)
        : current.default_chat_id;

    const nextAllowedRepoIds =
      'allowed_repo_ids' in incoming
        ? normalizeAllowedRepoIds(incoming.allowed_repo_ids)
        : current.allowed_repo_ids;

    const record = {
      default_chat_id: nextDefaultChatId,
      allowed_repo_ids_json:
        nextAllowedRepoIds !== null ? JSON.stringify(nextAllowedRepoIds) : null,
      updated_at: this.db.fn.now(),
    };

    if (existing) {
      await this.db('user_integration_settings')
        .where({ user_id: userId, integration_id: integrationId })
        .update(record);
    } else {
      await this.db('user_integration_settings').insert({
        user_id: userId,
        integration_id: integrationId,
        ...record,
      });
    }

    const saved = await this.db('user_integration_settings')
      .where({ user_id: userId, integration_id: integrationId })
      .first();
    return formatUserIntegrationSettingsRow(saved, userId, integrationId);
  }

  /** Returns the current user's Slack account links (`slack_user_links`). */
  async slackLinks(_data, params) {
    const userId = resolveTargetUserId(params);
    const rows = await this.db('slack_user_links')
      .where({ user_id: userId })
      .select('id', 'integration_id', 'slack_user_id', 'user_id', 'created_at')
      .orderBy('integration_id', 'asc');
    return { data: rows };
  }

  async getForUserAndIntegration(userId, integrationId) {
    const row = await this.db('user_integration_settings')
      .where({ user_id: userId, integration_id: integrationId })
      .first();
    return formatUserIntegrationSettingsRow(row, userId, integrationId);
  }

  async setDefaultChatIdIfEmpty(userId, integrationId, chatId) {
    const parsedUserId = parsePositiveInt(userId);
    const parsedIntegrationId = parsePositiveInt(integrationId);
    if (parsedUserId === null || parsedIntegrationId === null) return;
    const normalizedChatId = normalizeDefaultChatId(chatId);
    if (!normalizedChatId) return;

    const existing = await this.db('user_integration_settings')
      .where({ user_id: parsedUserId, integration_id: parsedIntegrationId })
      .first();
    if (!existing) {
      await this.db('user_integration_settings').insert({
        user_id: parsedUserId,
        integration_id: parsedIntegrationId,
        default_chat_id: normalizedChatId,
        updated_at: this.db.fn.now(),
      });
      return;
    }
    if (existing.default_chat_id) return;
    await this.db('user_integration_settings')
      .where({ user_id: parsedUserId, integration_id: parsedIntegrationId })
      .whereNull('default_chat_id')
      .update({
        default_chat_id: normalizedChatId,
        updated_at: this.db.fn.now(),
      });
  }
}

export function registerUserIntegrationSettingsService(app, path = 'user-integration-settings') {
  const service = new UserIntegrationSettingsService({ Model: app.get('db') });
  app.use(path, service, {
    methods: ['find', 'get', 'patch', 'slackLinks'],
  });
  app.service(path).hooks({
    before: {
      all: [requireUser],
    },
  });
}
