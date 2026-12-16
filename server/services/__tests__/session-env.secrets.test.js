import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from '../../test-utils/db.js';
import { encrypt } from '../../lib/encrypt.js';
import { loadSecretsForUser, stripServerEnv } from '../session-env.js';

const db = createTestDb();

describe('loadSecretsForUser', () => {
  beforeEach(async () => {
    await db('users').insert({ github_id: 1, username: 'alice', status: 'approved' });
  });

  it('lets personal secrets override global keys and decrypts values', async () => {
    await db('secrets').insert([
      { key: 'TOKEN', value_encrypted: encrypt('global'), user_id: null },
      { key: 'TOKEN', value_encrypted: encrypt('personal'), user_id: 1 },
      { key: 'ONLY_GLOBAL', value_encrypted: encrypt('g'), user_id: null },
    ]);
    const secrets = await loadSecretsForUser(db, 1);
    expect(secrets.TOKEN).toBe('personal');
    expect(secrets.ONLY_GLOBAL).toBe('g');
  });
});

describe('stripServerEnv', () => {
  it('strips server-only secrets including BOOTSTRAP_PASSWORD, SLACK_BOT_TOKEN, SLACK_APP_TOKEN, and DEV_USER_GH_KEY', () => {
    const cleaned = stripServerEnv({
      PATH: '/usr/bin',
      NODE_ENV: 'production',
      ENCRYPTION_KEY: 'secret-key',
      AUTH_GITHUB_CLIENT_ID: 'gh-id',
      AUTH_GITHUB_CLIENT_SECRET: 'gh-secret',
      AUTH_GITHUB_APP_SLUG: 'gh-app',
      DATA_DIR: '/data',
      PUBLIC_HOST: 'example.com',
      BOOTSTRAP_PASSWORD: 'bootstrap-password',
      SLACK_BOT_TOKEN: 'xoxb-123',
      SLACK_APP_TOKEN: 'xapp-123',
      DEV_USER_GH_KEY: '-----BEGIN RSA PRIVATE KEY-----',
      CUSTOM_VAR: 'keep-me',
    });

    expect(cleaned.PATH).toBe('/usr/bin');
    expect(cleaned.CUSTOM_VAR).toBe('keep-me');
    expect(cleaned.BOOTSTRAP_PASSWORD).toBeUndefined();
    expect(cleaned.SLACK_BOT_TOKEN).toBeUndefined();
    expect(cleaned.SLACK_APP_TOKEN).toBeUndefined();
    expect(cleaned.DEV_USER_GH_KEY).toBeUndefined();
    expect(cleaned.ENCRYPTION_KEY).toBeUndefined();
    expect(cleaned.AUTH_GITHUB_CLIENT_SECRET).toBeUndefined();
  });
});
