/**
 * Promotes Telegram bots in `integrations` from per-user to global admin-managed bots,
 * and adds per-user Telegram preferences (`user_telegram_settings`: Telegram handle,
 * optional default chat ID, allowed repositories, and inbound agent SDK/model/params).
 */

function safeParseJson(raw) {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function up(knex) {
  const hasUserSettings = await knex.schema.hasTable('user_telegram_settings');
  if (!hasUserSettings) {
    await knex.schema.createTable('user_telegram_settings', (t) => {
      t.increments('id').primary();
      t.integer('user_id')
        .notNullable()
        .unique()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE');
      t.string('telegram_username').nullable();
      t.string('default_chat_id').nullable();
      t.text('allowed_repo_ids_json').nullable();
      t.integer('inbound_agent_config_id')
        .nullable()
        .references('id')
        .inTable('agent_configs')
        .onDelete('SET NULL');
      t.text('inbound_model_json').nullable();
      t.timestamp('created_at').defaultTo(knex.fn.now());
      t.timestamp('updated_at').defaultTo(knex.fn.now());
    });
  }

  await knex.raw(
    'CREATE UNIQUE INDEX IF NOT EXISTS user_telegram_settings_username_unique ON user_telegram_settings (LOWER(telegram_username)) WHERE telegram_username IS NOT NULL'
  );

  const hasIntegrations = await knex.schema.hasTable('integrations');
  if (!hasIntegrations) return;

  const hasUserIdColumn = await knex.schema.hasColumn('integrations', 'user_id');
  if (!hasUserIdColumn) return;

  const existingIntegrations = await knex('integrations').select().orderBy('id', 'asc');
  const existingThreads = (await knex.schema.hasTable('integration_threads'))
    ? await knex('integration_threads').select().orderBy('id', 'asc')
    : [];

  // Preserve per-user default_chat_id and allowed_repo_ids into user_telegram_settings
  const userSettingsByUserId = new Map();
  for (const row of existingIntegrations) {
    if (row.user_id == null) continue;
    const cfg = safeParseJson(row.config_json);
    const defaultChatId =
      cfg.default_chat_id != null && String(cfg.default_chat_id).trim()
        ? String(cfg.default_chat_id).trim()
        : null;
    const allowedRepoIds = Array.isArray(cfg.allowed_repo_ids) ? cfg.allowed_repo_ids : null;
    if (!defaultChatId && allowedRepoIds == null) continue;

    const prev = userSettingsByUserId.get(row.user_id) || {
      default_chat_id: null,
      allowed_repo_ids_json: null,
    };
    if (!prev.default_chat_id && defaultChatId) {
      prev.default_chat_id = defaultChatId;
    }
    if (prev.allowed_repo_ids_json == null && allowedRepoIds != null) {
      prev.allowed_repo_ids_json = JSON.stringify(allowedRepoIds);
    }
    userSettingsByUserId.set(row.user_id, prev);
  }

  const now = new Date().toISOString();
  for (const [userId, prefs] of userSettingsByUserId) {
    const existing = await knex('user_telegram_settings').where({ user_id: userId }).first();
    if (!existing) {
      await knex('user_telegram_settings').insert({
        user_id: userId,
        default_chat_id: prefs.default_chat_id,
        allowed_repo_ids_json: prefs.allowed_repo_ids_json,
        created_at: now,
        updated_at: now,
      });
    }
  }

  // Drop integration_threads first (the only table with a FK to integrations)
  await knex.schema.dropTableIfExists('integration_threads');
  await knex.schema.dropTableIfExists('integrations');

  await knex.schema.createTable('integrations', (t) => {
    t.increments('id').primary();
    t.string('type').notNullable();
    t.string('name').notNullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    t.text('token_encrypted').notNullable();
    t.text('config_json').notNullable().defaultTo('{}');
    t.integer('last_update_id').nullable();
    t.timestamp('created_at').defaultTo(knex.fn.now());
    t.timestamp('updated_at').defaultTo(knex.fn.now());
    t.unique(['type', 'name']);
    t.index(['type', 'enabled']);
  });

  const usedNames = new Set();
  for (const row of existingIntegrations) {
    const cfg = safeParseJson(row.config_json);
    const cleanedConfig = {
      bot_username:
        typeof cfg.bot_username === 'string' && cfg.bot_username.trim()
          ? cfg.bot_username.trim()
          : null,
      api_base_url:
        typeof cfg.api_base_url === 'string' && cfg.api_base_url.trim()
          ? cfg.api_base_url.trim().replace(/\/+$/, '')
          : null,
    };

    let name = row.name;
    const key = `${row.type}:${String(name).toLowerCase()}`;
    if (usedNames.has(key)) {
      name = `${row.name} (${row.id})`;
    }
    usedNames.add(`${row.type}:${String(name).toLowerCase()}`);

    await knex('integrations').insert({
      id: row.id,
      type: row.type,
      name,
      enabled: row.enabled,
      token_encrypted: row.token_encrypted,
      config_json: JSON.stringify(cleanedConfig),
      last_update_id: row.last_update_id,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  await knex.schema.createTable('integration_threads', (t) => {
    t.increments('id').primary();
    t.integer('integration_id')
      .notNullable()
      .references('id')
      .inTable('integrations')
      .onDelete('CASCADE');
    t.string('external_chat_id').notNullable();
    t.string('external_thread_id').notNullable().defaultTo('');
    t.integer('session_id').nullable();
    t.timestamp('created_at').defaultTo(knex.fn.now());
    t.timestamp('updated_at').defaultTo(knex.fn.now());
    t.unique(['integration_id', 'external_chat_id', 'external_thread_id']);
    t.index(['session_id']);
  });

  for (const thread of existingThreads) {
    await knex('integration_threads').insert(thread);
  }
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS user_telegram_settings_username_unique');
  await knex.schema.dropTableIfExists('user_telegram_settings');
}
