import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { feathers } from 'feathers';
import { createMigratedTestDb } from '../../test-utils/db.js';
import { registerUserTelegramSettingsService } from '../feathers/user-telegram-settings.service.js';
import { requirePublicService } from '../feathers/public-services.js';

let db;
let app;
let alice;
let bob;
let aliceRepoId;
let bobRepoId;
let aliceConfigId;
let bobConfigId;

beforeEach(async () => {
  db = await createMigratedTestDb();
  app = feathers();
  app.set('db', db);
  registerUserTelegramSettingsService(app);

  const [aliceId] = await db('users').insert({
    github_id: 92001,
    username: 'alice',
    status: 'approved',
  });
  const [bobId] = await db('users').insert({
    github_id: 92002,
    username: 'bob',
    status: 'approved',
  });
  alice = { id: aliceId, username: 'alice' };
  bob = { id: bobId, username: 'bob' };

  [aliceRepoId] = await db('repos').insert({
    full_name: 'acme/alice-app',
    stripped_name: 'acme-alice-app',
    default_branch: 'main',
    repo_path: 'repos/acme-alice-app',
  });
  [bobRepoId] = await db('repos').insert({
    full_name: 'acme/bob-app',
    stripped_name: 'acme-bob-app',
    default_branch: 'main',
    repo_path: 'repos/acme-bob-app',
  });
  await db('user_repos').insert([
    { user_id: aliceId, repo_id: aliceRepoId },
    { user_id: bobId, repo_id: bobRepoId },
  ]);

  [aliceConfigId] = await db('agent_configs').insert({
    user_id: aliceId,
    label: 'Alice Claude',
    sdk: 'claude',
  });
  [bobConfigId] = await db('agent_configs').insert({
    user_id: bobId,
    label: 'Bob Claude',
    sdk: 'claude',
  });
});

afterEach(async () => {
  if (db) await db.destroy();
});

const service = () => app.service('user-telegram-settings');

describe('user-telegram-settings Feathers service', () => {
  it('is declared in PUBLIC_SERVICES', () => {
    expect(() =>
      requirePublicService({ path: 'user-telegram-settings', params: { provider: 'rest' } })
    ).not.toThrow();
  });

  it('returns default empty settings before any row is created', async () => {
    const res = await service().get('me', { user: alice, provider: 'rest' });
    expect(res).toMatchObject({
      user_id: alice.id,
      telegram_username: null,
      default_chat_id: null,
      allowed_repo_ids: null,
      inbound_agent_config_id: null,
      inbound_model: null,
    });
  });

  it('normalizes Telegram handle, enforces case-insensitive uniqueness, and resolves via findByTelegramUsername', async () => {
    const saved = await service().patch(
      'me',
      { telegram_username: '  @Alice_Dev  ', default_chat_id: ' 12345 ' },
      { user: alice, provider: 'rest' }
    );
    expect(saved.telegram_username).toBe('alice_dev');
    expect(saved.default_chat_id).toBe('12345');

    // Lookup works regardless of @ or casing
    const found = await service().findByTelegramUsername('@ALICE_DEV');
    expect(found?.user_id).toBe(alice.id);

    // Bob cannot claim Alice's handle
    await expect(
      service().patch('me', { telegram_username: 'ALICE_DEV' }, { user: bob, provider: 'rest' })
    ).rejects.toMatchObject({ code: 400 });

    // Invalid handles are rejected
    await expect(
      service().patch('me', { telegram_username: 'bad handle!' }, { user: bob, provider: 'rest' })
    ).rejects.toMatchObject({ code: 400 });
  });

  it('validates allowed_repo_ids against user linked repositories', async () => {
    const saved = await service().patch(
      'me',
      { allowed_repo_ids: [aliceRepoId] },
      { user: alice, provider: 'rest' }
    );
    expect(saved.allowed_repo_ids).toEqual([aliceRepoId]);

    await expect(
      service().patch('me', { allowed_repo_ids: [bobRepoId] }, { user: alice, provider: 'rest' })
    ).rejects.toMatchObject({ code: 400 });

    const cleared = await service().patch(
      'me',
      { allowed_repo_ids: null },
      { user: alice, provider: 'rest' }
    );
    expect(cleared.allowed_repo_ids).toBeNull();
  });

  it('validates inbound_agent_config_id and inbound_model, and clears model when config is cleared', async () => {
    const saved = await service().patch(
      'me',
      {
        inbound_agent_config_id: aliceConfigId,
        inbound_model: {
          model: 'claude-sonnet-4-5',
          model_params: [{ id: 'effort', value: 'high' }],
        },
      },
      { user: alice, provider: 'rest' }
    );
    expect(saved.inbound_agent_config_id).toBe(aliceConfigId);
    expect(saved.inbound_model).toEqual({
      model: 'claude-sonnet-4-5',
      model_params: [{ id: 'effort', value: 'high' }],
    });

    // Rejects another user's agent config
    await expect(
      service().patch(
        'me',
        { inbound_agent_config_id: bobConfigId },
        { user: alice, provider: 'rest' }
      )
    ).rejects.toMatchObject({ code: 400 });

    // Clearing config clears model too
    const reset = await service().patch(
      'me',
      { inbound_agent_config_id: null },
      { user: alice, provider: 'rest' }
    );
    expect(reset.inbound_agent_config_id).toBeNull();
    expect(reset.inbound_model).toBeNull();
  });

  it('setDefaultChatIdIfEmpty populates default_chat_id only when unset', async () => {
    await service().patch('me', { telegram_username: 'alice' }, { user: alice, provider: 'rest' });
    await service().setDefaultChatIdIfEmpty(alice.id, '9001');
    expect((await service().getForUser(alice.id)).default_chat_id).toBe('9001');

    // Does not overwrite an existing default_chat_id
    await service().setDefaultChatIdIfEmpty(alice.id, '9002');
    expect((await service().getForUser(alice.id)).default_chat_id).toBe('9001');
  });

  it('pins telegram_user_id once, blocks external spoofing, and resets when telegram_username changes', async () => {
    // External create/patch cannot spoof telegram_user_id
    const created = await service().create(
      { telegram_username: 'alice_tg', telegram_user_id: '999999' },
      { user: alice, provider: 'rest' }
    );
    expect(created.telegram_user_id).toBeNull();

    // Internal pin succeeds when unset
    const pinned = await service().pinTelegramUserId(alice.id, 555);
    expect(pinned?.telegram_user_id).toBe('555');

    // Subsequent pin cannot overwrite an already-pinned ID
    const secondPin = await service().pinTelegramUserId(alice.id, 666);
    expect(secondPin).toBeNull();
    expect((await service().getForUser(alice.id)).telegram_user_id).toBe('555');

    // Saving the same username (even with different casing/@) preserves telegram_user_id
    const sameHandle = await service().patch(
      'me',
      { telegram_username: '@ALICE_TG', default_chat_id: '42' },
      { user: alice, provider: 'rest' }
    );
    expect(sameHandle.telegram_user_id).toBe('555');

    // External patch cannot overwrite telegram_user_id
    const spoofAttempt = await service().patch(
      'me',
      { telegram_user_id: '777', default_chat_id: '43' },
      { user: alice, provider: 'rest' }
    );
    expect(spoofAttempt.telegram_user_id).toBe('555');

    // Changing telegram_username resets telegram_user_id to null
    const changed = await service().patch(
      'me',
      { telegram_username: 'alice_new_tg' },
      { user: alice, provider: 'rest' }
    );
    expect(changed.telegram_username).toBe('alice_new_tg');
    expect(changed.telegram_user_id).toBeNull();
  });
});
