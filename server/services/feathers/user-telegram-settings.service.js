import { BadRequest, Forbidden } from 'feathers/errors';
import { coerceModelParams } from '../../../shared/agent-session-defaults.js';
import { requireUser, only } from './hooks.js';

const WRITABLE_FIELDS = [
  'telegram_username',
  'default_chat_id',
  'allowed_repo_ids',
  'inbound_agent_config_id',
  'inbound_model',
];

const TELEGRAM_USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;

function parsePositiveInt(value) {
  if (typeof value === 'boolean' || value === null || value === '' || value === undefined) {
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

export function normalizeTelegramUsername(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new BadRequest('telegram_username must be a string or null');
  }
  const cleaned = value.trim().replace(/^@+/, '').toLowerCase();
  if (!cleaned) return null;
  if (!TELEGRAM_USERNAME_RE.test(cleaned)) {
    throw new BadRequest(
      'Telegram handle must be 3–32 characters using letters, numbers, and underscores only.'
    );
  }
  return cleaned;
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

function normalizeInboundModel(value) {
  if (value === null || value === undefined || value === '') return null;
  let obj = value;
  if (typeof value === 'string') {
    try {
      obj = JSON.parse(value);
    } catch {
      throw new BadRequest('inbound_model must be an object or null');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new BadRequest('inbound_model must be an object or null');
  }
  const model = typeof obj.model === 'string' ? obj.model.trim() : '';
  if (!model) return null;
  const modelParams = coerceModelParams(obj.model_params);
  return { model, model_params: modelParams };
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

export function formatUserTelegramSettingsRow(row, userId = null) {
  if (!row) {
    return {
      id: null,
      user_id: userId != null ? Number(userId) : null,
      telegram_username: null,
      telegram_user_id: null,
      default_chat_id: null,
      allowed_repo_ids: null,
      inbound_agent_config_id: null,
      inbound_model: null,
      created_at: null,
      updated_at: null,
    };
  }
  const parsedRepos = parseJsonSafe(row.allowed_repo_ids_json);
  const allowedRepoIds = Array.isArray(parsedRepos)
    ? parsedRepos.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : null;
  const parsedModel = parseJsonSafe(row.inbound_model_json);
  const inboundModel =
    parsedModel && typeof parsedModel === 'object' && typeof parsedModel.model === 'string'
      ? {
          model: parsedModel.model,
          model_params:
            Array.isArray(parsedModel.model_params) && parsedModel.model_params.length > 0
              ? parsedModel.model_params
              : null,
        }
      : null;

  return {
    id: row.id,
    user_id: Number(row.user_id),
    telegram_username: row.telegram_username ?? null,
    telegram_user_id: row.telegram_user_id ?? null,
    default_chat_id: row.default_chat_id ?? null,
    allowed_repo_ids: allowedRepoIds,
    inbound_agent_config_id:
      row.inbound_agent_config_id != null ? Number(row.inbound_agent_config_id) : null,
    inbound_model: inboundModel,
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

class UserTelegramSettingsService {
  constructor(options) {
    this.options = options;
  }

  get db() {
    return this.options.Model;
  }

  async _upsertForUser(userId, incoming = {}) {
    const existing = await this.db('user_telegram_settings').where({ user_id: userId }).first();
    const current = formatUserTelegramSettingsRow(existing, userId);

    const nextUsername =
      'telegram_username' in incoming
        ? normalizeTelegramUsername(incoming.telegram_username)
        : current.telegram_username;

    if (nextUsername) {
      const clash = await this.db('user_telegram_settings')
        .whereRaw('LOWER(telegram_username) = ?', [nextUsername.toLowerCase()])
        .whereNot('user_id', userId)
        .first();
      if (clash) {
        throw new BadRequest('That Telegram handle is already linked to another Baguette account.');
      }
    }

    const nextDefaultChatId =
      'default_chat_id' in incoming
        ? normalizeDefaultChatId(incoming.default_chat_id)
        : current.default_chat_id;

    let nextAllowedRepoIds = current.allowed_repo_ids;
    if ('allowed_repo_ids' in incoming) {
      nextAllowedRepoIds = normalizeAllowedRepoIds(incoming.allowed_repo_ids);
      if (Array.isArray(nextAllowedRepoIds) && nextAllowedRepoIds.length > 0) {
        const linkedRows = await this.db('user_repos')
          .join('repos', 'repos.id', 'user_repos.repo_id')
          .where('user_repos.user_id', userId)
          .whereNull('repos.deleted_at')
          .whereIn('user_repos.repo_id', nextAllowedRepoIds)
          .select('user_repos.repo_id');
        const linkedSet = new Set(linkedRows.map((r) => Number(r.repo_id)));
        const unlinked = nextAllowedRepoIds.filter((repoId) => !linkedSet.has(repoId));
        if (unlinked.length > 0) {
          throw new BadRequest(`Repository ID(s) not linked to user: ${unlinked.join(', ')}`);
        }
      }
    }

    let nextConfigId = current.inbound_agent_config_id;
    let nextModel = current.inbound_model;
    if ('inbound_agent_config_id' in incoming) {
      const rawCfg = incoming.inbound_agent_config_id;
      if (rawCfg === null || rawCfg === undefined || rawCfg === '') {
        nextConfigId = null;
        nextModel = null;
      } else {
        const parsedCfgId = parsePositiveInt(rawCfg);
        if (parsedCfgId === null) {
          throw new BadRequest('inbound_agent_config_id must be a positive integer or null');
        }
        const cfgRow = await this.db('agent_configs')
          .where({ id: parsedCfgId, user_id: userId })
          .whereNull('deleted_at')
          .first();
        if (!cfgRow) {
          throw new BadRequest('Selected agent configuration was not found.');
        }
        nextConfigId = cfgRow.id;
      }
    }

    if ('inbound_model' in incoming) {
      nextModel = nextConfigId != null ? normalizeInboundModel(incoming.inbound_model) : null;
    }

    const now = new Date().toISOString();
    const usernameChanged =
      'telegram_username' in incoming && nextUsername !== current.telegram_username;
    const record = {
      telegram_username: nextUsername,
      default_chat_id: nextDefaultChatId,
      allowed_repo_ids_json: nextAllowedRepoIds == null ? null : JSON.stringify(nextAllowedRepoIds),
      inbound_agent_config_id: nextConfigId,
      inbound_model_json: nextModel == null ? null : JSON.stringify(nextModel),
      updated_at: now,
    };
    if (usernameChanged) {
      // Re-linking or clearing the handle must unpin the previous numeric Telegram user ID.
      record.telegram_user_id = null;
    }

    if (existing) {
      await this.db('user_telegram_settings').where({ user_id: userId }).update(record);
    } else {
      await this.db('user_telegram_settings').insert({
        user_id: userId,
        ...record,
        created_at: now,
      });
    }

    const saved = await this.db('user_telegram_settings').where({ user_id: userId }).first();
    return formatUserTelegramSettingsRow(saved, userId);
  }

  async find(params) {
    const userId = resolveTargetUserId(params);
    const row = await this.db('user_telegram_settings').where({ user_id: userId }).first();
    return formatUserTelegramSettingsRow(row, userId);
  }

  async get(_id, params) {
    const userId = resolveTargetUserId(params);
    const row = await this.db('user_telegram_settings').where({ user_id: userId }).first();
    return formatUserTelegramSettingsRow(row, userId);
  }

  async create(data, params) {
    const userId = resolveTargetUserId(params, data?.user_id);
    return this._upsertForUser(userId, data || {});
  }

  async patch(_id, data, params) {
    const userId = resolveTargetUserId(params, data?.user_id);
    return this._upsertForUser(userId, data || {});
  }

  // --- Internal helpers (not exposed via Feathers methods) ---

  async getForUser(userId) {
    const parsed = parsePositiveInt(userId);
    if (parsed === null) return null;
    const row = await this.db('user_telegram_settings').where({ user_id: parsed }).first();
    return row ? formatUserTelegramSettingsRow(row, parsed) : null;
  }

  async findByTelegramUsername(username) {
    if (typeof username !== 'string') return null;
    const cleaned = username.trim().replace(/^@+/, '').toLowerCase();
    if (!cleaned) return null;
    const row = await this.db('user_telegram_settings')
      .whereRaw('LOWER(telegram_username) = ?', [cleaned])
      .first();
    return row ? formatUserTelegramSettingsRow(row, row.user_id) : null;
  }

  async setDefaultChatIdIfEmpty(userId, chatId) {
    const parsed = parsePositiveInt(userId);
    const normalizedChatId = normalizeDefaultChatId(chatId);
    if (parsed === null || !normalizedChatId) return;
    const row = await this.db('user_telegram_settings').where({ user_id: parsed }).first();
    if (!row || row.default_chat_id) return;
    await this.db('user_telegram_settings')
      .where({ user_id: parsed })
      .whereNull('default_chat_id')
      .update({
        default_chat_id: normalizedChatId,
        updated_at: new Date().toISOString(),
      });
  }

  /**
   * Atomically pin the immutable numeric Telegram `from.id` on first authorized message.
   * Only writes when `telegram_user_id` is currently null.
   */
  async pinTelegramUserId(userId, telegramUserId) {
    const parsed = parsePositiveInt(userId);
    const normalizedId =
      telegramUserId != null && String(telegramUserId).trim() !== ''
        ? String(telegramUserId).trim()
        : null;
    if (parsed === null || !normalizedId) return null;
    const updated = await this.db('user_telegram_settings')
      .where({ user_id: parsed })
      .whereNull('telegram_user_id')
      .update({
        telegram_user_id: normalizedId,
        updated_at: new Date().toISOString(),
      });
    if (!updated) return null;
    const row = await this.db('user_telegram_settings').where({ user_id: parsed }).first();
    return row ? formatUserTelegramSettingsRow(row, parsed) : null;
  }
}

export function registerUserTelegramSettingsService(app, path = 'user-telegram-settings') {
  const service = new UserTelegramSettingsService({ Model: app.get('db') });
  app.use(path, service, {
    methods: ['find', 'get', 'create', 'patch'],
  });
  app.service(path).hooks({
    before: {
      all: [requireUser],
      create: [only(WRITABLE_FIELDS)],
      patch: [only(WRITABLE_FIELDS)],
    },
  });
}
