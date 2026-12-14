import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestDb } from '../../test-utils/db.js';
import { buildSystemPromptAppend } from '../session-prompt.js';

vi.mock('../baguette-config.js', () => ({
  BAGUETTE_DIR: '.baguette',
  loadBaguetteConfig: vi.fn().mockResolvedValue(null),
  loadBaguetteAgentPrompt: vi.fn().mockResolvedValue(null),
  interpolateEnv: vi.fn(),
  getScriptBlock: vi.fn(),
}));

vi.mock('../../config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    resolveDataDirRelativePath: vi.fn((p) => p || ''),
  };
});

const db = createTestDb();

let seq = 0;

async function seedUser() {
  await db('users')
    .insert({ github_id: 5001, username: 'tg-alice', status: 'approved' })
    .onConflict('github_id')
    .ignore();
  return db('users').where({ username: 'tg-alice' }).first();
}

async function seedRepo(userId, fullName, strippedName) {
  await db('repos')
    .insert({
      full_name: fullName,
      stripped_name: strippedName,
      repo_path: `/tmp/${strippedName}`,
    })
    .onConflict('full_name')
    .ignore();
  const repo = await db('repos').where({ full_name: fullName }).first();
  await db('user_repos')
    .insert({ user_id: userId, repo_id: repo.id })
    .onConflict(['user_id', 'repo_id'])
    .ignore();
  return repo;
}

async function seedIntegration(overrides = {}) {
  seq += 1;
  const now = new Date().toISOString();
  const [id] = await db('integrations').insert({
    type: 'telegram',
    name: `Bot ${seq}`,
    enabled: 1,
    token_encrypted: 'enc-placeholder',
    config_json: JSON.stringify({
      bot_username: null,
      api_base_url: null,
    }),
    created_at: now,
    updated_at: now,
    ...overrides,
  });
  return db('integrations').where({ id }).first();
}

async function seedUserTelegramSettings(userId, allowedRepoIds = null) {
  const now = new Date().toISOString();
  await db('user_telegram_settings')
    .insert({
      user_id: userId,
      allowed_repo_ids_json: allowedRepoIds == null ? null : JSON.stringify(allowedRepoIds),
      created_at: now,
      updated_at: now,
    })
    .onConflict('user_id')
    .merge({
      allowed_repo_ids_json: allowedRepoIds == null ? null : JSON.stringify(allowedRepoIds),
      updated_at: now,
    });
}

async function seedGlobalSession(userId, fields = {}) {
  seq += 1;
  const [id] = await db('sessions').insert({
    user_id: userId,
    is_global: 1,
    repo_id: null,
    repo_full_name: '',
    base_branch: '',
    initial_prompt: 'Hello',
    short_id: `glb-${seq}`,
    status: 'running',
    ...fields,
  });
  return db('sessions').where({ id }).first();
}

beforeEach(async () => {
  await db('sessions').delete();
  await db('user_telegram_settings').delete();
  await db('integrations').delete();
  await db('user_repos').delete();
  await db('repos').delete();
});

describe('buildSystemPromptAppend — Telegram global sessions', () => {
  it('returns global-prompt only for a regular global session without an integration', async () => {
    const user = await seedUser();
    const session = await seedGlobalSession(user.id);

    const prompt = await buildSystemPromptAppend(session, { db });

    expect(prompt).toContain('This is a **global session**');
    expect(prompt).toContain('read-only file access');
    expect(prompt).toContain('web fetch');
    expect(prompt).not.toContain('Telegram conversation');
    expect(prompt).not.toContain('TelegramSendMessage');
    expect(prompt).not.toContain('Repository restrictions');
    expect(prompt).not.toContain('{{');
  });

  it('appends telegram-prompt with integration name, chat ID, and sender hint for a Telegram global session', async () => {
    const user = await seedUser();
    const integration = await seedIntegration({
      name: 'Personal Telegram',
    });
    const session = await seedGlobalSession(user.id, {
      integration_id: integration.id,
      integration_context_json: JSON.stringify({
        chat_id: '123456789',
        message_thread_id: 42,
        from_username: 'alice_tg',
      }),
    });

    const prompt = await buildSystemPromptAppend(session, { db });

    expect(prompt).toContain('This is a **global session**');
    expect(prompt).toContain('# Telegram conversation');
    expect(prompt).toContain('Personal Telegram');
    expect(prompt).toContain('chat `123456789`');
    expect(prompt).toContain('topic 42');
    expect(prompt).toContain('@alice_tg');
    expect(prompt).toContain('all_messages` (default)');
    expect(prompt).toContain('SetTelegramOutboundSendMode');
    expect(prompt).toContain('TelegramSendMessage');
    expect(prompt).toContain('AskUserQuestions');
    expect(prompt).toContain('interactive inline buttons');
    expect(prompt).toContain('Prefer calling `AskUserQuestions`');
    expect(prompt).toContain('This Telegram topic is only this session');
    expect(prompt).toContain('Watched-session user-message pings are informational');
    expect(prompt).toContain('Do not duplicate a child’s questions');
    expect(prompt).toContain('CreatePlan');
    expect(prompt).toContain('CreateSession(notify_parent: true)');
    expect(prompt).toContain('end turns and wake-up turns');
    expect(prompt).toContain('read-only file access');
    expect(prompt).toContain('web fetch');
    expect(prompt).not.toContain('Repository restrictions');
    expect(prompt).not.toContain('{{');
  });

  it('includes an explicit Repository restrictions section listing only allowed repositories', async () => {
    const user = await seedUser();
    const allowedRepoA = await seedRepo(user.id, 'acme/web-app', 'acme-web-app');
    const allowedRepoB = await seedRepo(user.id, 'acme/api-server', 'acme-api-server');
    const blockedRepo = await seedRepo(user.id, 'acme/secret-infra', 'acme-secret-infra');

    const integration = await seedIntegration({
      name: 'Restricted Bot',
    });
    await seedUserTelegramSettings(user.id, [allowedRepoA.id, allowedRepoB.id]);
    const session = await seedGlobalSession(user.id, {
      integration_id: integration.id,
      integration_context_json: JSON.stringify({ chat_id: '555000' }),
    });

    const prompt = await buildSystemPromptAppend(session, { db });

    expect(prompt).toContain('# Telegram conversation');
    expect(prompt).toContain('## Repository restrictions');
    expect(prompt).toContain(`\`acme/web-app\` (id: \`${allowedRepoA.id}\`)`);
    expect(prompt).toContain('`acme-web-app`');
    expect(prompt).toContain(`\`acme/api-server\` (id: \`${allowedRepoB.id}\`)`);
    expect(prompt).toContain('`acme-api-server`');
    expect(prompt).not.toContain('acme/secret-infra');
    expect(prompt).not.toContain(`id: \`${blockedRepo.id}\``);
    expect(prompt).not.toContain('{{');
  });

  it('states when allowed_repo_ids is an empty array', async () => {
    const user = await seedUser();
    await seedRepo(user.id, 'acme/blocked', 'acme-blocked');

    const integration = await seedIntegration({
      name: 'Locked Bot',
    });
    await seedUserTelegramSettings(user.id, []);
    const session = await seedGlobalSession(user.id, {
      integration_id: integration.id,
      integration_context_json: JSON.stringify({ chat_id: '777111' }),
    });

    const prompt = await buildSystemPromptAppend(session, { db });

    expect(prompt).toContain('## Repository restrictions');
    expect(prompt).toContain('No repositories are currently enabled for this integration.');
    expect(prompt).not.toContain('acme/blocked');
    expect(prompt).not.toContain('{{');
  });

  it('describes both outbound modes regardless of the session send-mode field', async () => {
    const user = await seedUser();
    const integration = await seedIntegration({ name: 'Quiet Bot' });
    const session = await seedGlobalSession(user.id, {
      integration_id: integration.id,
      integration_context_json: JSON.stringify({
        chat_id: '4242',
        outbound_send_mode: 'mcp',
      }),
    });

    const prompt = await buildSystemPromptAppend(session, { db });

    expect(prompt).toContain('all_messages` (default)');
    expect(prompt).toContain('**`mcp`:**');
    expect(prompt).toContain('SetTelegramOutboundSendMode');
    expect(prompt).toContain('TelegramSendMessage');
    expect(prompt).not.toContain('{{');
  });
});
