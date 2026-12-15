import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import knex from 'knex';
import { feathers } from 'feathers';
import path from 'path';
import { fileURLToPath } from 'url';
import { registerUserIntegrationSettingsService } from '../feathers/user-integration-settings.service.js';
import { resolveAllowedRepoIdsForSession } from '../mcp/lib/integration-repo-access.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../migrations');

let db;
let app;
let alice;
let slackApp;
let telegramBot;

beforeAll(async () => {
  db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    pool: {
      afterCreate: (conn, done) => {
        conn.pragma('foreign_keys = ON');
        done(null, conn);
      },
    },
  });
  await db.migrate.latest({ directory: migrationsDir });

  app = feathers();
  app.set('db', db);
  registerUserIntegrationSettingsService(app);
});

afterAll(async () => {
  await db?.destroy();
});

beforeEach(async () => {
  await db('user_integration_settings').delete();
  await db('slack_user_links').delete();
  await db('integrations').delete();
  await db('users').delete();

  const [aliceId] = await db('users').insert({
    github_id: 'gh-alice',
    username: 'alice',
    status: 'approved',
  });
  alice = { id: aliceId, username: 'alice', approved: 1 };

  const [slackId] = await db('integrations').insert({
    type: 'slack',
    name: 'Slack One',
    token_encrypted: 'enc-slack',
    enabled: 1,
    config_json: JSON.stringify({ allowed_repo_ids: [1, 2] }),
  });
  slackApp = { id: slackId };

  const [telegramId] = await db('integrations').insert({
    type: 'telegram',
    name: 'Telegram One',
    token_encrypted: 'enc-tg',
    enabled: 1,
    config_json: JSON.stringify({ bot_username: 'tg_one' }),
  });
  telegramBot = { id: telegramId };
});

describe('user-integration-settings service', () => {
  it('upserts per-integration default_chat_id and allowed_repo_ids and lists slackLinks', async () => {
    const svc = app.service('user-integration-settings');

    const patchedSlack = await svc.patch(
      slackApp.id,
      { allowed_repo_ids: [2, 3] },
      { user: alice }
    );
    expect(patchedSlack.integration_id).toBe(slackApp.id);
    expect(patchedSlack.allowed_repo_ids).toEqual([2, 3]);

    const patchedTg = await svc.patch(
      telegramBot.id,
      { default_chat_id: '555001', allowed_repo_ids: [1] },
      { user: alice }
    );
    expect(patchedTg.default_chat_id).toBe('555001');
    expect(patchedTg.allowed_repo_ids).toEqual([1]);

    const found = await svc.find({ user: alice });
    expect(found.data).toHaveLength(2);

    await db('slack_user_links').insert({
      integration_id: slackApp.id,
      slack_user_id: 'U999',
      user_id: alice.id,
    });
    const links = await svc.slackLinks({}, { user: alice });
    expect(links.data).toHaveLength(1);
    expect(links.data[0].slack_user_id).toBe('U999');
  });

  it('intersects admin and user allowed_repo_ids for Slack and uses per-bot repos for Telegram', async () => {
    const svc = app.service('user-integration-settings');
    await svc.patch(slackApp.id, { allowed_repo_ids: [2, 3] }, { user: alice });
    await svc.patch(telegramBot.id, { allowed_repo_ids: [4] }, { user: alice });

    const slackSet = await resolveAllowedRepoIdsForSession(db, {
      user_id: alice.id,
      integration_id: slackApp.id,
    });
    expect([...slackSet]).toEqual([2]);

    const tgSet = await resolveAllowedRepoIdsForSession(db, {
      user_id: alice.id,
      integration_id: telegramBot.id,
    });
    expect([...tgSet]).toEqual([4]);
  });
});
