/**
 * Fixtures for the Slack tests, on the real migrated schema (see test-utils/db.js).
 */
import { feathers } from 'feathers';
import { encrypt } from '../../lib/encrypt.js';
import { registerSlackService } from '../feathers/slack.service.js';
import { insertTestSession } from '../../test-utils/db.js';

let counter = 0;
const next = () => (counter += 1);

export async function insertUser(db, overrides = {}) {
  const n = next();
  const [id] = await db('users').insert({
    github_id: 1000 + n,
    username: `user${n}`,
    status: 'approved',
    ...overrides,
  });
  return id;
}

export async function insertSlackApp(db, overrides = {}) {
  const {
    name = `app${next()}`,
    bot_token_encrypted = encrypt('xoxb-test'),
    app_token_encrypted = encrypt('xapp-test'),
    signing_secret_encrypted = encrypt('signing-secret'),
    client_secret_encrypted = null,
    client_id = null,
    api_app_id = 'A1',
    bot_user_id = 'UBOT',
    team_id = null,
    team_name = null,
    installed_at = null,
    allowed_repo_ids = null,
    enabled = 1,
    ...rest
  } = overrides;
  const config = {
    client_id,
    api_app_id,
    bot_user_id,
    team_id,
    team_name,
    installed_at,
    allowed_repo_ids:
      typeof allowed_repo_ids === 'string'
        ? JSON.parse(allowed_repo_ids)
        : (allowed_repo_ids ?? null),
    ...rest,
  };
  const now = new Date().toISOString();
  const [id] = await db('integrations').insert({
    type: 'slack',
    name,
    enabled,
    token_encrypted: bot_token_encrypted,
    config_json: JSON.stringify(config),
    created_at: now,
    updated_at: now,
  });
  await db('slack_integration_secrets').insert({
    integration_id: id,
    app_token_encrypted,
    client_secret_encrypted,
    signing_secret_encrypted,
    created_at: now,
    updated_at: now,
  });
  return id;
}

export const linkSlackUser = (db, slackAppId, slackUserId, userId) =>
  db('slack_user_links').insert({
    integration_id: slackAppId,
    slack_user_id: slackUserId,
    user_id: userId,
  });

/** A session with its builder agent; pass `status: 'running'` for a working agent. */
export function insertSession(db, userId, overrides = {}) {
  return insertTestSession(db, {
    user_id: userId,
    repo_full_name: 'acme/web',
    base_branch: 'main',
    initial_prompt: 'do things',
    ...overrides,
  });
}

/** A Slack global session (global, typed with its Slack integration) with its builder agent. */
export function insertGlobalSession(db, userId, slackAppId, overrides = {}) {
  return insertTestSession(db, {
    user_id: userId,
    repo_full_name: '',
    base_branch: 'main',
    is_global: 1,
    integration_id: slackAppId,
    integration_context_json: JSON.stringify({ type: 'slack' }),
    initial_prompt: 'hello',
    ...overrides,
  });
}

/** Makes a global session serve a thread. */
export async function insertThread(db, sessionId, fields = {}) {
  const { channel_id = 'C1', thread_ts = '9.9', integration_id, slack_app_id } = fields;
  let resolvedIntegrationId = integration_id ?? slack_app_id;
  if (resolvedIntegrationId == null) {
    const session = await db('sessions').where({ id: sessionId }).first();
    resolvedIntegrationId = session?.integration_id;
  }
  return db('integration_threads').insert({
    integration_id: resolvedIntegrationId,
    session_id: sessionId,
    external_chat_id: channel_id,
    external_thread_id: thread_ts,
  });
}

export async function insertAssistantMessage(db, sessionId, text, { agentId } = {}) {
  const agent =
    agentId ?? (await db('agents').where({ session_id: sessionId, is_primary: 1 }).first())?.id;
  const [id] = await db('session_messages').insert({
    session_id: sessionId,
    agent_id: agent,
    type: 'assistant',
    message_json: JSON.stringify({ type: 'assistant', blocks: [{ type: 'text', text }] }),
    agent_sdk: 'claude',
    model: 'sonnet',
  });
  return id;
}

/** Stored Slack integration + secrets + identity config, as columns used to look on slack_apps. */
export async function storedSlackAppRow(db, id) {
  const query = db('integrations').where({ type: 'slack' });
  if (id != null) query.andWhere({ id });
  const integration = await query.first();
  if (!integration) return null;
  const secrets = await db('slack_integration_secrets')
    .where({ integration_id: integration.id })
    .first();
  let config = {};
  try {
    config = JSON.parse(integration.config_json || '{}');
  } catch {
    config = {};
  }
  return {
    ...integration,
    bot_token_encrypted: integration.token_encrypted,
    ...secrets,
    ...config,
  };
}

/** App rows as the admin/slack service returns them internally (decrypted). */
export const decryptedApp = (overrides = {}) => ({
  id: 1,
  name: 'baguette',
  bot_token: 'xoxb-test',
  app_token: 'xapp-test',
  bot_user_id: 'UBOT',
  api_app_id: 'A1',
  ...overrides,
});

/** A Feathers app with the real Slack services on the test database, plus any stub services. */
export function slackTestApp(db, stubs = {}) {
  const app = feathers();
  app.set('db', db);
  registerSlackService(app);
  for (const [path, service] of Object.entries(stubs)) app.use(path, service);
  return app;
}
