import { BadRequest, NotFound } from 'feathers/errors';
import { encryptFields, decryptFields, requireUser, requireAdmin } from './hooks.js';
import { authTest, testSocketModeToken } from '../slack/slack.js';
import { decrypt } from '../../lib/encrypt.js';
import { parseRepoScope, serializeRepoScope } from '../slack/slack-repo-scope.js';

const SLACK_CONFIG_IDENTITY_KEYS = [
  'api_app_id',
  'team_id',
  'team_name',
  'bot_user_id',
  'installed_at',
];

function parseSlackConfig(configJson) {
  if (configJson && typeof configJson === 'object' && !Array.isArray(configJson)) {
    return { ...configJson };
  }
  if (typeof configJson !== 'string' || !configJson.trim()) return {};
  try {
    const parsed = JSON.parse(configJson);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function composeSlackAppRow(integration, secrets = {}) {
  const cfg = parseSlackConfig(integration.config_json);
  const allowed = cfg.allowed_repo_ids;
  return {
    id: integration.id,
    name: integration.name,
    bot_token_encrypted: integration.token_encrypted ?? '',
    app_token_encrypted: secrets.app_token_encrypted ?? null,
    api_app_id: cfg.api_app_id ?? null,
    team_id: cfg.team_id ?? null,
    team_name: cfg.team_name ?? null,
    bot_user_id: cfg.bot_user_id ?? null,
    installed_at: cfg.installed_at ?? null,
    installed: Boolean(cfg.team_id),
    allowed_repo_ids: Array.isArray(allowed) ? JSON.stringify(allowed) : null,
    created_at: integration.created_at ?? null,
    updated_at: integration.updated_at ?? null,
  };
}

function slackConfigFromWrite(data, baseConfig = {}) {
  const next = { ...baseConfig };
  if (data.allowed_repo_ids !== undefined) {
    next.allowed_repo_ids = parseRepoScope(data.allowed_repo_ids);
  }
  for (const key of SLACK_CONFIG_IDENTITY_KEYS) {
    if (data[key] !== undefined) next[key] = data[key] ?? null;
  }
  return next;
}

/**
 * Replace `slack_session_allowed_users` for one global session.
 * Shared by the internal service method and callers that only have a knex handle.
 */
export async function replaceSessionAllowedUsers(db, sessionId, slackUserIds) {
  await db.transaction(async (trx) => {
    await trx('slack_session_allowed_users').where({ session_id: sessionId }).delete();
    const ids = [...new Set(slackUserIds)];
    if (!ids.length) return;
    await trx('slack_session_allowed_users').insert(
      ids.map((slack_user_id) => ({ session_id: sessionId, slack_user_id }))
    );
  });
}

/**
 * Admin-level Slack apps stored as `integrations` (`type = slack`) plus
 * `slack_integration_secrets`. The stored bot token is workspace-wide — Slack MCP tools post
 * with it, not a per-user credential.
 */
class SlackAppsService {
  constructor(options) {
    this.options = options;
  }

  get db() {
    return this.options.Model;
  }

  async _secrets(integrationId) {
    return this.db('slack_integration_secrets').where({ integration_id: integrationId }).first();
  }

  async _row(id) {
    const integration = await this.db('integrations').where({ id, type: 'slack' }).first();
    if (!integration) throw new NotFound('Slack app not found');
    const secrets = await this._secrets(integration.id);
    return composeSlackAppRow(integration, secrets ?? {});
  }

  async find(_params) {
    const rows = await this.db('integrations').where({ type: 'slack' }).orderBy('name', 'asc');
    const out = [];
    for (const row of rows) {
      const secrets = await this._secrets(row.id);
      out.push(composeSlackAppRow(row, secrets ?? {}));
    }
    return out;
  }

  async get(id, _params) {
    return this._row(id);
  }

  async create(data, _params) {
    const now = data.created_at ?? data.updated_at ?? new Date().toISOString();
    const config = slackConfigFromWrite(data, {});
    const [id] = await this.db('integrations').insert({
      type: 'slack',
      name: data.name,
      enabled: 1,
      token_encrypted: data.bot_token_encrypted ?? '',
      config_json: JSON.stringify(config),
      created_at: now,
      updated_at: now,
    });
    await this.db('slack_integration_secrets').insert({
      integration_id: id,
      app_token_encrypted: data.app_token_encrypted ?? null,
      client_secret_encrypted: data.client_secret_encrypted ?? null,
      signing_secret_encrypted: data.signing_secret_encrypted ?? null,
      created_at: now,
      updated_at: now,
    });
    return this._row(id);
  }

  async patch(id, data, _params) {
    const integration = await this.db('integrations').where({ id, type: 'slack' }).first();
    if (!integration) throw new NotFound('Slack app not found');
    const now = data.updated_at ?? new Date().toISOString();
    const integrationPatch = { updated_at: now };
    if (data.name !== undefined) integrationPatch.name = data.name;
    if (data.bot_token_encrypted !== undefined) {
      integrationPatch.token_encrypted = data.bot_token_encrypted;
    }

    const configKeys = ['allowed_repo_ids', ...SLACK_CONFIG_IDENTITY_KEYS];
    const hasConfig = configKeys.some((key) => data[key] !== undefined);
    if (hasConfig) {
      integrationPatch.config_json = JSON.stringify(
        slackConfigFromWrite(data, parseSlackConfig(integration.config_json))
      );
    }
    if (Object.keys(integrationPatch).length) {
      await this.db('integrations').where({ id }).update(integrationPatch);
    }

    const secretPatch = { updated_at: now };
    if (data.app_token_encrypted !== undefined) {
      secretPatch.app_token_encrypted = data.app_token_encrypted;
    }
    if (data.client_secret_encrypted !== undefined) {
      secretPatch.client_secret_encrypted = data.client_secret_encrypted;
    }
    if (data.signing_secret_encrypted !== undefined) {
      secretPatch.signing_secret_encrypted = data.signing_secret_encrypted;
    }
    const secretFields = Object.keys(secretPatch).filter((k) => k !== 'updated_at');
    if (secretFields.length) {
      const existing = await this._secrets(id);
      if (existing) {
        await this.db('slack_integration_secrets')
          .where({ integration_id: id })
          .update(secretPatch);
      } else {
        await this.db('slack_integration_secrets').insert({
          integration_id: id,
          app_token_encrypted: secretPatch.app_token_encrypted ?? null,
          client_secret_encrypted: secretPatch.client_secret_encrypted ?? null,
          signing_secret_encrypted: secretPatch.signing_secret_encrypted ?? null,
          created_at: now,
          updated_at: now,
        });
      }
    }
    return this._row(id);
  }

  async remove(id, _params) {
    const row = await this._row(id);
    await this.db('integration_threads').where({ integration_id: id }).delete();
    await this.db('user_integration_settings').where({ integration_id: id }).delete();
    await this.db('slack_user_links').where({ integration_id: id }).delete();
    await this.db('sessions').where({ integration_id: id }).update({ integration_id: null });
    await this.db('slack_integration_secrets').where({ integration_id: id }).delete();
    await this.db('integrations').where({ id, type: 'slack' }).delete();
    return row;
  }

  /** Connects a Slack user to a Baguette user (moving an existing link to the new account). */
  async linkUser({ slack_app_id: slackAppId, slack_user_id: slackUserId, user_id: userId }) {
    await this._row(slackAppId);
    const existing = await this.db('slack_user_links')
      .where({ integration_id: slackAppId, slack_user_id: slackUserId })
      .first();
    if (existing) {
      await this.db('slack_user_links').where({ id: existing.id }).update({ user_id: userId });
      return;
    }
    await this.db('slack_user_links').insert({
      integration_id: slackAppId,
      slack_user_id: slackUserId,
      user_id: userId,
    });
  }

  /** Stores who the bot is in its workspace, learned when Socket Mode connects. */
  async saveIdentity(id, { bot_user_id, team_id, team_name, api_app_id }) {
    const identity = { bot_user_id, team_id, team_name, api_app_id };
    const defined = Object.fromEntries(Object.entries(identity).filter(([, v]) => v !== undefined));
    if (!Object.keys(defined).length) return;
    const integration = await this.db('integrations').where({ id, type: 'slack' }).first();
    if (!integration) throw new NotFound('Slack app not found');
    const next = { ...parseSlackConfig(integration.config_json), ...defined };
    await this.db('integrations')
      .where({ id })
      .update({
        config_json: JSON.stringify(next),
        updated_at: new Date().toISOString(),
      });
  }

  /** Internal: not listed in Feathers `methods`. */
  async replaceSessionAllowedUsers(sessionId, slackUserIds) {
    return replaceSessionAllowedUsers(this.db, sessionId, slackUserIds);
  }

  /** Verifies stored tokens against Slack, reporting workspace, scopes, and Socket Mode status. */
  async test(id, _params) {
    const row = await this._row(id);
    const decryptOptional = (ciphertext) => {
      if (!ciphertext) return null;
      try {
        return decrypt(ciphertext);
      } catch {
        return null;
      }
    };
    const botToken = decryptOptional(row.bot_token_encrypted);
    if (!botToken) throw new BadRequest('No Slack bot token configured.');

    const identity = await authTest(botToken);
    const appToken = decryptOptional(row.app_token_encrypted);
    if (!appToken) {
      return {
        ...identity,
        socket_mode_configured: false,
        socket_mode_ok: null,
        socket_mode_error: null,
      };
    }

    try {
      await testSocketModeToken(appToken);
      return {
        ...identity,
        socket_mode_configured: true,
        socket_mode_ok: true,
        socket_mode_error: null,
      };
    } catch (err) {
      return {
        ...identity,
        socket_mode_configured: true,
        socket_mode_ok: false,
        socket_mode_error: err?.message || 'Socket Mode token check failed',
      };
    }
  }
}

function pickSlackAppFields(context) {
  const data = {};
  if (context.data.name !== undefined) {
    data.name = typeof context.data.name === 'string' ? context.data.name.trim() : '';
  }
  for (const field of ['bot_token', 'app_token']) {
    if (context.data[field] !== undefined) data[field] = context.data[field];
  }
  if (context.data.allowed_repo_ids !== undefined) {
    data.allowed_repo_ids = serializeRepoScope(context.data.allowed_repo_ids);
  }
  context.data = data;
  return context;
}

function requireNameOnCreate(context) {
  if (!context.data.name) throw new BadRequest('name is required');
  return context;
}

function requireBotTokenOnCreate(context) {
  const token = typeof context.data.bot_token === 'string' ? context.data.bot_token.trim() : '';
  if (!token) throw new BadRequest('bot_token is required');
  context.data.bot_token = token;
  return context;
}

function rejectEmptyBotToken(context) {
  if (context.data.bot_token === undefined) return context;
  const token = typeof context.data.bot_token === 'string' ? context.data.bot_token.trim() : '';
  if (!token) throw new BadRequest('bot_token cannot be empty');
  context.data.bot_token = token;
  return context;
}

async function requireUniqueName(context) {
  if (context.data.name === undefined) return context;
  if (!context.data.name) throw new BadRequest('name is required');
  const query = context.app
    .get('db')('integrations')
    .where({ type: 'slack', name: context.data.name });
  if (context.id != null) query.whereNot('id', context.id);
  if (await query.first()) {
    throw new BadRequest(`A Slack app named "${context.data.name}" already exists.`);
  }
  return context;
}

function touchTimestamps(context) {
  const now = new Date().toISOString();
  if (context.method === 'create') context.data.created_at = now;
  context.data.updated_at = now;
  return context;
}

const SECRET_FIELDS = {
  bot_token: 'bot_token_encrypted',
  app_token: 'app_token_encrypted',
};
const encryptToken = encryptFields(SECRET_FIELDS);
const decryptInternal = decryptFields(SECRET_FIELDS);

/**
 * Stored secrets never leave the server: external callers only learn whether each one is set
 * (`has_bot_token`, …). Server-side callers (the bot, Socket Mode) get the plaintext.
 */
function exposeSecrets(context) {
  if (!context.params.provider) return decryptInternal(context);
  const hide = (row) => {
    for (const [plain, encrypted] of Object.entries(SECRET_FIELDS)) {
      row[`has_${plain}`] = Boolean(row[encrypted]);
      delete row[encrypted];
      delete row[plain];
    }
  };
  if (Array.isArray(context.result)) context.result.forEach(hide);
  else if (context.result) hide(context.result);
  return context;
}

/** `allowed_repo_ids` is stored as JSON; clients see an array (null: every repository). */
function decodeRepoScope(context) {
  const decode = (row) => {
    row.allowed_repo_ids = parseRepoScope(row.allowed_repo_ids);
  };
  if (Array.isArray(context.result)) context.result.forEach(decode);
  else if (context.result) decode(context.result);
  return context;
}

const slackHooks = {
  before: {
    all: [requireUser, requireAdmin],
    create: [
      pickSlackAppFields,
      requireNameOnCreate,
      requireBotTokenOnCreate,
      requireUniqueName,
      encryptToken,
      touchTimestamps,
    ],
    patch: [
      pickSlackAppFields,
      rejectEmptyBotToken,
      requireUniqueName,
      encryptToken,
      touchTimestamps,
    ],
  },
  after: {
    find: [exposeSecrets, decodeRepoScope],
    get: [exposeSecrets, decodeRepoScope],
    create: [exposeSecrets, decodeRepoScope],
    patch: [exposeSecrets, decodeRepoScope],
    remove: [exposeSecrets],
  },
};

export function registerSlackService(app, path = 'admin/slack') {
  app.use(path, new SlackAppsService({ Model: app.get('db') }), {
    methods: ['find', 'get', 'create', 'patch', 'remove', 'test'],
  });
  app.service(path).hooks(slackHooks);
  // Server-side calls get plaintext secrets, so no event of this service may ever reach a client.
  app.service(path).publish?.(() => null);
}
