import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { feathers } from 'feathers';
import { createMigratedTestDb } from '../../test-utils/db.js';
import {
  registerIntegrationsService,
  parseIntegrationConfig,
  sanitizeIntegrationForPublish,
} from '../feathers/integrations.service.js';
import { requirePublicService } from '../feathers/public-services.js';

const { mockGetMe, mockAuthTest } = vi.hoisted(() => ({
  mockGetMe: vi.fn(),
  mockAuthTest: vi.fn(),
}));

vi.mock('../telegram.js', () => ({
  getMe: mockGetMe,
}));

vi.mock('../slack/slack.js', () => ({
  authTest: mockAuthTest,
}));

let db;
let app;
let adminUser;
let regularUser;
let pollerSyncSpy;

beforeEach(async () => {
  vi.clearAllMocks();
  delete process.env.ENABLE_MOCK_AGENT;
  db = await createMigratedTestDb();
  app = feathers();
  app.set('db', db);
  pollerSyncSpy = vi.fn().mockResolvedValue(undefined);
  app.set('telegramPoller', { syncIntegration: pollerSyncSpy });
  registerIntegrationsService(app);

  const [adminId] = await db('users').insert({
    github_id: 91001,
    username: 'admin-alice',
    status: 'approved',
    admin: 1,
  });
  const [userId] = await db('users').insert({
    github_id: 91002,
    username: 'member-bob',
    status: 'approved',
    admin: 0,
  });
  adminUser = { id: adminId, username: 'admin-alice', admin: true };
  regularUser = { id: userId, username: 'member-bob', admin: false };
});

afterEach(async () => {
  delete process.env.ENABLE_MOCK_AGENT;
  if (db) await db.destroy();
});

const service = () => app.service('integrations');

describe('integrations Feathers service (global admin-managed)', () => {
  it('is declared in PUBLIC_SERVICES', () => {
    expect(() =>
      requirePublicService({ path: 'integrations', params: { provider: 'rest' } })
    ).not.toThrow();
  });

  it('normalizes malformed and partial config_json safely', () => {
    expect(parseIntegrationConfig(null)).toEqual({
      bot_username: null,
      api_base_url: null,
    });
    expect(parseIntegrationConfig('{not-valid-json')).toEqual({
      bot_username: null,
      api_base_url: null,
    });
    expect(
      parseIntegrationConfig(
        JSON.stringify({
          bot_username: '  baguette_bot ',
          api_base_url: 'http://127.0.0.1:9999///',
        })
      )
    ).toEqual({
      bot_username: 'baguette_bot',
      api_base_url: 'http://127.0.0.1:9999',
    });
    expect(parseIntegrationConfig(null, 'slack')).toEqual({
      client_id: null,
      api_app_id: null,
      team_id: null,
      team_name: null,
      bot_user_id: null,
      installed_at: null,
      allowed_repo_ids: null,
    });
    expect(
      parseIntegrationConfig(
        JSON.stringify({
          team_name: ' Acme ',
          allowed_repo_ids: [4, 2, 2],
          app_token: 'xapp-secret',
        }),
        'slack'
      )
    ).toEqual({
      client_id: null,
      api_app_id: null,
      team_id: null,
      team_name: 'Acme',
      bot_user_id: null,
      installed_at: null,
      allowed_repo_ids: [4, 2],
    });
    expect(
      parseIntegrationConfig(JSON.stringify({ allowed_repo_ids: [] }), 'slack').allowed_repo_ids
    ).toBeNull();
  });

  it('rejects unauthenticated external requests', async () => {
    await expect(service().find({ provider: 'rest' })).rejects.toMatchObject({ code: 401 });
    await expect(
      service().create({ type: 'telegram', name: 'Anon', token: 'tok' }, { provider: 'rest' })
    ).rejects.toMatchObject({ code: 401 });
  });

  it('allows any authenticated user to read bots (without token) while restricting mutations/test to admins', async () => {
    const rawToken = '123456789:AAH_super_secret_telegram_bot_token_9999';
    const created = await service().create(
      {
        type: 'telegram',
        name: 'Baguette Bot',
        token: rawToken,
      },
      { user: adminUser, provider: 'rest' }
    );

    // Admin sees masked token only
    expect(created.has_token).toBe(true);
    expect(created.token).toBeUndefined();
    expect(created.token_encrypted).toBeUndefined();
    expect(created.token_masked).toBeTruthy();
    expect(created.token_masked).not.toContain('AAH_super_secret');
    expect(created.token_masked).toContain('999');

    // Raw DB stores encrypted token
    const rawRow = await db('integrations').where({ id: created.id }).first();
    expect(rawRow.token_encrypted).toBeTruthy();
    expect(rawRow.token_encrypted).not.toContain(rawToken);

    // Non-admin can list and get, with token_masked omitted (null)
    const memberList = await service().find({ user: regularUser, provider: 'rest' });
    expect(memberList.data).toHaveLength(1);
    expect(memberList.data[0].name).toBe('Baguette Bot');
    expect(memberList.data[0].token_masked).toBeNull();
    expect(memberList.data[0].token).toBeUndefined();

    const memberGet = await service().get(created.id, { user: regularUser, provider: 'rest' });
    expect(memberGet.token_masked).toBeNull();

    // Non-admin cannot create, patch, remove, or test
    await expect(
      service().create(
        { type: 'telegram', name: 'Member Bot', token: 'tok' },
        { user: regularUser, provider: 'rest' }
      )
    ).rejects.toMatchObject({ code: 403 });
    await expect(
      service().patch(created.id, { name: 'Hacked' }, { user: regularUser, provider: 'rest' })
    ).rejects.toMatchObject({ code: 403 });
    await expect(
      service().remove(created.id, { user: regularUser, provider: 'rest' })
    ).rejects.toMatchObject({ code: 403 });
    await expect(
      service().test({ id: created.id }, { user: regularUser, provider: 'rest' })
    ).rejects.toMatchObject({ code: 403 });

    // Internal callers get decrypted token
    const internal = await service().get(created.id, {});
    expect(internal.token).toBe(rawToken);
  });

  it('enforces case-insensitive unique bot names globally', async () => {
    await service().create(
      { type: 'telegram', name: 'Baguette Bot', token: 'tok-1' },
      { user: adminUser, provider: 'rest' }
    );
    await expect(
      service().create(
        { type: 'telegram', name: 'baguette bot', token: 'tok-2' },
        { user: adminUser, provider: 'rest' }
      )
    ).rejects.toMatchObject({ code: 400 });
  });

  it('validates type, name, and token on create and patch', async () => {
    await expect(
      service().create(
        { type: 'discord', name: 'Bad', token: 'tok' },
        { user: adminUser, provider: 'rest' }
      )
    ).rejects.toMatchObject({ code: 400 });
    await expect(
      service().create(
        { type: 'telegram', name: '   ', token: 'tok' },
        { user: adminUser, provider: 'rest' }
      )
    ).rejects.toMatchObject({ code: 400 });
    await expect(
      service().create(
        { type: 'telegram', name: 'No Token', token: '' },
        { user: adminUser, provider: 'rest' }
      )
    ).rejects.toMatchObject({ code: 400 });

    const created = await service().create(
      { type: 'telegram', name: 'Valid Bot', token: 'tok-initial' },
      { user: adminUser, provider: 'rest' }
    );
    await expect(
      service().patch(created.id, { token: '  ' }, { user: adminUser, provider: 'rest' })
    ).rejects.toMatchObject({ code: 400 });
  });

  it('gates api_base_url behind ENABLE_MOCK_AGENT and validates URL protocol', async () => {
    await expect(
      service().create(
        {
          type: 'telegram',
          name: 'Blocked Base',
          token: 'tok',
          config: { api_base_url: 'http://127.0.0.1:9999' },
        },
        { user: adminUser, provider: 'rest' }
      )
    ).rejects.toMatchObject({ code: 400 });

    process.env.ENABLE_MOCK_AGENT = 'true';
    const created = await service().create(
      {
        type: 'telegram',
        name: 'Mock Bot',
        token: 'tok',
        config: { api_base_url: 'http://127.0.0.1:9999/' },
      },
      { user: adminUser, provider: 'rest' }
    );
    expect(created.config.api_base_url).toBe('http://127.0.0.1:9999');
  });

  it('calls getMe on test(), caches bot_username, and notifies telegramPoller on lifecycle changes', async () => {
    process.env.ENABLE_MOCK_AGENT = 'true';
    const created = await service().create(
      {
        type: 'telegram',
        name: 'Test Bot',
        token: 'tok-test',
        config: { api_base_url: 'http://127.0.0.1:9191' },
      },
      { user: adminUser, provider: 'rest' }
    );
    expect(pollerSyncSpy).toHaveBeenCalledWith(created.id);

    mockGetMe.mockResolvedValueOnce({
      bot_id: 555,
      username: 'baguette_global_bot',
      first_name: 'Baguette',
    });

    const result = await service().test({ id: created.id }, { user: adminUser, provider: 'rest' });
    expect(result).toEqual({
      ok: true,
      bot_id: 555,
      username: 'baguette_global_bot',
      first_name: 'Baguette',
    });
    expect(mockGetMe).toHaveBeenCalledWith('tok-test', { baseUrl: 'http://127.0.0.1:9191' });

    const reloaded = await service().get(created.id, { user: regularUser, provider: 'rest' });
    expect(reloaded.config.bot_username).toBe('baguette_global_bot');

    await service().patch(created.id, { enabled: false }, { user: adminUser, provider: 'rest' });
    await service().remove(created.id, { user: adminUser, provider: 'rest' });
    expect(pollerSyncSpy).toHaveBeenCalledTimes(3);
  });

  it('deletes integration_threads and nulls sessions.integration_id on remove', async () => {
    const bot = await service().create(
      { type: 'telegram', name: 'Removable Bot', token: 'tok-rem' },
      { user: adminUser, provider: 'rest' }
    );
    const [sessionId] = await db('sessions').insert({
      user_id: regularUser.id,
      repo_full_name: '',
      base_branch: '',
      short_id: 'rem1',
      initial_prompt: 'hello',
      is_global: 1,
      integration_id: bot.id,
      status: 'stopped',
    });
    await service().setThreadSession(bot.id, '42', '10', sessionId);

    await service().remove(bot.id, { user: adminUser, provider: 'rest' });

    expect(await db('integration_threads').where({ integration_id: bot.id })).toEqual([]);
    const sessionRow = await db('sessions').where({ id: sessionId }).first();
    expect(sessionRow.integration_id).toBeNull();
  });

  it('sanitizes payloads for SSE broadcast without exposing token or token_masked', () => {
    const sanitized = sanitizeIntegrationForPublish({
      id: 1,
      type: 'telegram',
      name: 'Global Bot',
      enabled: 1,
      token: 'secret-token-value',
      token_masked: '****alue',
      config_json: JSON.stringify({ bot_username: 'global_bot' }),
    });
    expect(sanitized.token).toBeUndefined();
    expect(sanitized.token_encrypted).toBeUndefined();
    expect(sanitized.token_masked).toBeNull();
    expect(sanitized.has_token).toBe(true);
    expect(sanitized.config.bot_username).toBe('global_bot');
  });

  it('creates a Slack integration with extra secrets off the generic token field', async () => {
    const created = await service().create(
      {
        type: 'slack',
        name: 'Acme Slack',
        token: 'xoxb-bot',
        app_token: 'xapp-app',
        signing_secret: 'sign-secret',
        config: { allowed_repo_ids: [1, 2], team_name: 'Acme' },
      },
      { user: adminUser, provider: 'rest' }
    );
    expect(created.type).toBe('slack');
    expect(created.config).toMatchObject({
      team_name: 'Acme',
      allowed_repo_ids: [1, 2],
    });
    expect(created.config).not.toHaveProperty('app_token');
    expect(created.token).toBeUndefined();

    const secrets = await db('slack_integration_secrets')
      .where({ integration_id: created.id })
      .first();
    expect(secrets.app_token_encrypted).toBeTruthy();
    expect(secrets.signing_secret_encrypted).toBeTruthy();
    expect(secrets.app_token_encrypted).not.toContain('xapp-app');

    mockAuthTest.mockResolvedValueOnce({
      team: 'Acme',
      teamId: 'T1',
      user: 'baguette',
      userId: 'UBOT',
    });
    const result = await service().test({ id: created.id }, { user: adminUser, provider: 'rest' });
    expect(result).toMatchObject({ ok: true, team: 'Acme', team_id: 'T1' });
    expect(mockAuthTest).toHaveBeenCalledWith('xoxb-bot');
    expect(mockGetMe).not.toHaveBeenCalled();
  });

  it('treats an empty Slack allowed_repo_ids list as unrestricted, matching admin/slack', async () => {
    const created = await service().create(
      {
        type: 'slack',
        name: 'Scoped Slack',
        token: 'xoxb-bot',
        config: { allowed_repo_ids: [1] },
      },
      { user: adminUser, provider: 'rest' }
    );
    expect(created.config.allowed_repo_ids).toEqual([1]);

    const patched = await service().patch(
      created.id,
      { config: { allowed_repo_ids: [] } },
      { user: adminUser, provider: 'rest' }
    );
    expect(patched.config.allowed_repo_ids).toBeNull();

    const stored = JSON.parse(
      (await db('integrations').where({ id: created.id }).first()).config_json
    );
    expect(stored.allowed_repo_ids).toBeNull();
  });
});
