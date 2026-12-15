/**
 * Slack-as-integration migration (118): unused slack_apps dropped, Slack identity tables added.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import Knex from 'knex';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

let db;
beforeEach(async () => {
  db = Knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    migrations: { directory },
  });
  await db.migrate.latest();
});
afterEach(() => db.destroy());

const columns = async (table) =>
  (await db.raw('select name from pragma_table_info(?)', [table])).map((c) => c.name);
const tables = async () =>
  (await db('sqlite_master').where({ type: 'table' }).select('name')).map((t) => t.name);

const insertSession = (userId, fields = {}) =>
  db('sessions').insert({
    user_id: userId,
    is_global: 1,
    repo_full_name: '',
    base_branch: 'main',
    initial_prompt: 'p',
    ...fields,
  });

async function seed() {
  const [userId] = await db('users').insert({ github_id: 1, username: 'u', status: 'approved' });
  const [integrationId] = await db('integrations').insert({
    type: 'slack',
    name: 'baguette',
    token_encrypted: 'x',
    config_json: '{}',
  });
  return { userId, integrationId };
}

describe('118: Slack as an integration', () => {
  it('drops unused Slack app tables and session columns', async () => {
    expect(await tables()).not.toContain('slack_apps');
    expect(await tables()).not.toContain('slack_session_threads');
    expect(await tables()).not.toContain('slack_threads');
    expect(await columns('sessions')).not.toContain('slack_app_id');
    expect(await columns('sessions')).not.toContain('slack_owner');
    expect(await columns('sessions')).not.toContain('slack_approvals');
    expect(await columns('sessions')).toContain('integration_id');
    expect(await columns('sessions')).toContain('integration_context_json');
  });

  it('adds Slack-only identity tables on integrations', async () => {
    expect(await tables()).toContain('slack_session_allowed_users');
    expect(await tables()).toContain('slack_user_links');
    expect(await tables()).toContain('slack_integration_secrets');
    expect(await tables()).toContain('integration_threads');
    expect(await columns('slack_user_links')).toEqual(
      expect.arrayContaining(['integration_id', 'slack_user_id', 'user_id'])
    );
    expect(await columns('slack_user_links')).not.toContain('slack_app_id');
    expect(await columns('slack_integration_secrets')).toEqual(
      expect.arrayContaining([
        'integration_id',
        'app_token_encrypted',
        'client_secret_encrypted',
        'signing_secret_encrypted',
      ])
    );
  });

  it('links one Slack user per integration once', async () => {
    const { userId, integrationId } = await seed();
    const link = { integration_id: integrationId, slack_user_id: 'U1', user_id: userId };
    await db('slack_user_links').insert(link);
    await expect(db('slack_user_links').insert(link)).rejects.toThrow(/UNIQUE/);
  });

  it('lets one user own several live global sessions in one Slack integration', async () => {
    const { userId, integrationId } = await seed();
    await insertSession(userId, { integration_id: integrationId });
    await expect(insertSession(userId, { integration_id: integrationId })).resolves.toBeDefined();
  });

  it('records each served thread and allowed user once', async () => {
    const { userId, integrationId } = await seed();
    const [sessionId] = await insertSession(userId, { integration_id: integrationId });
    const now = new Date().toISOString();
    const thread = {
      integration_id: integrationId,
      session_id: sessionId,
      external_chat_id: 'C1',
      external_thread_id: '9.9',
      created_at: now,
      updated_at: now,
    };
    await db('integration_threads').insert(thread);
    await expect(db('integration_threads').insert(thread)).rejects.toThrow(/UNIQUE/);
    const allowed = { session_id: sessionId, slack_user_id: 'U2' };
    await db('slack_session_allowed_users').insert(allowed);
    await expect(db('slack_session_allowed_users').insert(allowed)).rejects.toThrow(/UNIQUE/);
  });

  it('rolls back to slack_apps from 023 and re-applies', async () => {
    await db.migrate.down({ name: '118_slack_as_integration.js' });
    expect(await tables()).toContain('slack_apps');
    expect(await tables()).not.toContain('slack_session_threads');
    expect(await tables()).not.toContain('slack_integration_secrets');
    expect(await tables()).not.toContain('slack_user_links');
    expect(await tables()).not.toContain('slack_session_allowed_users');
    expect(await columns('sessions')).not.toContain('slack_app_id');
    expect(await columns('slack_apps')).toEqual(
      expect.arrayContaining(['name', 'bot_token_encrypted'])
    );

    await db.migrate.latest();
    expect(await tables()).not.toContain('slack_apps');
    expect(await tables()).toContain('slack_integration_secrets');
    expect(await tables()).toContain('slack_user_links');
    expect(await tables()).toContain('slack_session_allowed_users');
  });
});
