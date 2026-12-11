import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as cache from '../../lib/cache.js';
import { feathers } from 'feathers';
import { createTestDb } from '../../test-utils/db.js';
import { registerAgentConfigsService } from '../feathers/agent-configs.service.js';
import { AGENT_CONFIG_DELETED_MESSAGE } from '../agent-config-deleted.js';
import { loadOwnedAgentConfigDecrypted } from '../agent-context.js';
import { registerSdkPlugin } from '../../agent-sdks/registry.js';
import { claudeAgentSdkPlugin } from '../../agent-sdks/claude/index.js';
import { ANTHROPIC_API_KEY_ENV } from '../../../shared/agent-config-api-key-env.js';

registerSdkPlugin(claudeAgentSdkPlugin);

const db = createTestDb();
const params = (user) => ({ provider: 'rest', user });

function makeApp() {
  const app = feathers();
  app.set('db', db);
  registerAgentConfigsService(app);
  app.service('agent-configs').registerSdk({
    key: 'claude',
    label: 'Claude',
    service_path: 'claude-agent',
  });
  app.service('agent-configs').registerSdk({
    key: 'cursor',
    label: 'Cursor',
    service_path: 'cursor-agent',
    credentialSchema: { envVarOptions: null, defaultEnvVar: null, hasApiUrl: false },
  });
  app.service('agent-configs').registerSdk({
    key: 'antigravity',
    label: 'Antigravity',
    service_path: 'antigravity-agent',
    requiresApiKey: false,
  });
  app.service('agent-configs').registerSdk({
    key: 'codex',
    label: 'Codex',
    service_path: 'codex-agent',
    requiresApiKey: false,
  });
  app.service('agent-configs').registerSdk({
    key: 'mock',
    label: 'Mock',
    service_path: 'mock-agent',
    requiresApiKey: false,
    ownerOnlySystemAuth: false,
  });
  return app;
}

let app;
let user1;
let nonOwner;

beforeEach(async () => {
  await db('users').insert({ github_id: 1, username: 'alice', status: 'approved', owner: 1 });
  await db('users').insert({ github_id: 2, username: 'bob', status: 'approved', owner: 0 });
  user1 = await db('users').where({ username: 'alice' }).first();
  nonOwner = await db('users').where({ username: 'bob' }).first();
  app = makeApp();
  await app.setup();
});

describe('agent-configs external format', () => {
  it('reports api_key_configured on find after decrypt strips api_key_encrypted', async () => {
    const created = await app
      .service('agent-configs')
      .create({ label: 'Keyed', sdk: 'claude', api_key: 'sk-ant-secret-key' }, params(user1));
    const listed = await app.service('agent-configs').find(params(user1));
    const row = listed.data.find((c) => c.id === created.id);
    expect(row.api_key_configured).toBe(true);
    expect(row.api_key).toBeTruthy();
    expect(row.api_key).not.toBe('sk-ant-secret-key');
    expect(row.api_key_encrypted).toBeUndefined();
  });

  it('api_key_configured is false when no key is stored', async () => {
    const created = await app
      .service('agent-configs')
      .create({ label: 'NoKey', sdk: 'claude' }, params(user1));
    const external = await app.service('agent-configs').get(created.id, params(user1));
    expect(external.api_key_configured).toBe(false);
    expect(external.api_key).toBeNull();
  });
});

describe('agent-configs create validation', () => {
  it('requires label on create', async () => {
    await expect(
      app.service('agent-configs').create({ sdk: 'claude' }, params(user1))
    ).rejects.toMatchObject({ name: 'BadRequest', message: 'label is required' });
  });

  it('persists a custom label on create', async () => {
    const created = await app
      .service('agent-configs')
      .create({ label: 'My Gateway', sdk: 'claude' }, params(user1));
    expect(created.label).toBe('My Gateway');
    const row = await db('agent_configs').where({ id: created.id }).first();
    expect(row.label).toBe('My Gateway');
  });

  it('rejects an unknown sdk on create', async () => {
    await expect(
      app.service('agent-configs').create({ label: 'Nope', sdk: 'unknown-sdk' }, params(user1))
    ).rejects.toMatchObject({ name: 'BadRequest', message: 'Unknown agent SDK "unknown-sdk"' });
  });
});

describe('agent-configs logo', () => {
  it('stores and returns logo', async () => {
    const created = await app
      .service('agent-configs')
      .create({ label: 'OR', sdk: 'claude', logo: 'OpenRouter' }, params(user1));
    expect(created.logo).toBe('OpenRouter');
    const row = await db('agent_configs').where({ id: created.id }).first();
    expect(row.logo).toBe('OpenRouter');
  });

  it('rejects invalid logo', async () => {
    await expect(
      app
        .service('agent-configs')
        .create({ label: 'Bad', sdk: 'claude', logo: 'not-a-logo' }, params(user1))
    ).rejects.toMatchObject({ name: 'BadRequest' });
  });
});

describe('agent-configs default_model', () => {
  it('stores JSON and returns a parsed object', async () => {
    const created = await app.service('agent-configs').create(
      {
        label: 'GW',
        sdk: 'claude',
        api_key: 'sk-ant-test',
        default_model: { model: 'sonnet', model_params: [{ id: 'fast', value: 'true' }] },
      },
      params(user1)
    );
    const row = await db('agent_configs').where({ id: created.id }).first();
    expect(JSON.parse(row.default_model)).toEqual({
      model: 'sonnet',
      model_params: [{ id: 'fast', value: 'true' }],
    });
    const external = await app.service('agent-configs').get(created.id, params(user1));
    expect(external.default_model).toEqual({
      model: 'sonnet',
      model_params: [{ id: 'fast', value: 'true' }],
    });
  });

  it('clears default_model when patched to null', async () => {
    const created = await app
      .service('agent-configs')
      .create({ label: 'A', sdk: 'claude', default_model: { model: 'opus' } }, params(user1));
    const updated = await app
      .service('agent-configs')
      .patch(created.id, { default_model: null }, params(user1));
    expect(updated.default_model).toEqual({ model: null, model_params: null });
    const row = await db('agent_configs').where({ id: created.id }).first();
    expect(row.default_model).toBeNull();
  });
});

describe('agent-configs remove', () => {
  it('soft-deletes and hides from find/get', async () => {
    const spare = await app
      .service('agent-configs')
      .create({ label: 'Keep', sdk: 'claude' }, params(user1));
    const doomed = await app
      .service('agent-configs')
      .create({ label: 'Gone', sdk: 'claude' }, params(user1));
    await app.service('agent-configs').remove(doomed.id, params(user1));
    const row = await db('agent_configs').where({ id: doomed.id }).first();
    expect(row.deleted_at).toBeTruthy();
    await expect(app.service('agent-configs').get(doomed.id, params(user1))).rejects.toMatchObject({
      name: 'NotFound',
    });
    const listed = await app.service('agent-configs').find(params(user1));
    expect(listed.data.some((c) => c.id === doomed.id)).toBe(false);
    await expect(app.service('agent-configs').get(spare.id, params(user1))).resolves.toBeTruthy();
  });

  it('soft-deletes even when references exist', async () => {
    const doomed = await app
      .service('agent-configs')
      .create({ label: 'Gone', sdk: 'claude' }, params(user1));
    await db('users').where({ id: user1.id }).update({ agent_default_config_id: doomed.id });
    await app.service('agent-configs').remove(doomed.id, params(user1));
    const row = await db('agent_configs').where({ id: doomed.id }).first();
    expect(row.deleted_at).toBeTruthy();
    const user = await db('users').where({ id: user1.id }).first();
    expect(user.agent_default_config_id).toBe(doomed.id);
  });

  it('allows reusing the label after soft delete', async () => {
    const doomed = await app
      .service('agent-configs')
      .create({ label: 'Reuse', sdk: 'claude' }, params(user1));
    await app.service('agent-configs').remove(doomed.id, params(user1));
    const again = await app
      .service('agent-configs')
      .create({ label: 'Reuse', sdk: 'claude' }, params(user1));
    expect(again.label).toBe('Reuse');
    expect(again.id).not.toBe(doomed.id);
  });

  it('listModels and SDK loaders reject a soft-deleted config', async () => {
    const doomed = await app
      .service('agent-configs')
      .create({ label: 'Gone', sdk: 'claude', api_key: 'sk-ant-test' }, params(user1));
    await app.service('agent-configs').remove(doomed.id, params(user1));
    await expect(
      app.service('agent-configs').listModels({ id: doomed.id }, params(user1))
    ).rejects.toMatchObject({
      name: 'BadRequest',
      message: AGENT_CONFIG_DELETED_MESSAGE,
    });
    await expect(loadOwnedAgentConfigDecrypted(doomed.id, user1.id, db)).rejects.toMatchObject({
      name: 'BadRequest',
      message: AGENT_CONFIG_DELETED_MESSAGE,
    });
  });
});

describe('agent-configs credential schema', () => {
  it('defaults api_key_env_var from the plugin schema on create', async () => {
    const created = await app
      .service('agent-configs')
      .create({ label: 'Claude Env', sdk: 'claude' }, params(user1));
    expect(created.api_key_env_var).toBe(ANTHROPIC_API_KEY_ENV);
    const row = await db('agent_configs').where({ id: created.id }).first();
    expect(row.api_key_env_var).toBe(ANTHROPIC_API_KEY_ENV);
  });

  it('stores null api_key_env_var when the schema has no default', async () => {
    const created = await app
      .service('agent-configs')
      .create(
        { label: 'Cursor Env', sdk: 'cursor', api_key_env_var: 'CURSOR_API_KEY' },
        params(user1)
      );
    expect(created.api_key_env_var).toBeNull();
    const row = await db('agent_configs').where({ id: created.id }).first();
    expect(row.api_key_env_var).toBeNull();
  });

  it('exposes getSdkMetas as a custom method', async () => {
    const metas = await app.service('agent-configs').getSdkMetas({}, params(user1));
    const keys = metas.map((m) => m.key);
    expect(keys).toEqual(expect.arrayContaining(['claude', 'cursor']));
    const claude = metas.find((m) => m.key === 'claude');
    expect(claude.credentialSchema.hasApiUrl).toBe(true);
    expect(claude.adaptTools).toBeUndefined();
  });
});

describe('agent-configs provider cache', () => {
  it('clears the SDK provider catalog after create and patch', async () => {
    const spy = vi.spyOn(cache, 'clear').mockResolvedValue(undefined);
    const created = await app.service('agent-configs').create(
      {
        label: 'Cache Claude',
        sdk: 'claude',
        api_key: 'sk-ant-cache',
        api_url: 'https://api.anthropic.com',
      },
      params(user1)
    );
    expect(spy).toHaveBeenCalledWith('anthropic-models:https://api.anthropic.com');
    spy.mockClear();
    await app
      .service('agent-configs')
      .patch(created.id, { label: 'Cache Claude 2' }, params(user1));
    expect(spy).toHaveBeenCalledWith('anthropic-models:https://api.anthropic.com');
    spy.mockRestore();
  });
});

describe('agent-configs owner api_key enforcement', () => {
  it('rejects non-owner creating claude, cursor, antigravity, or codex config without an api_key', async () => {
    await expect(
      app
        .service('agent-configs')
        .create({ label: 'Blank Claude', sdk: 'claude', api_key: '' }, params(nonOwner))
    ).rejects.toMatchObject({ name: 'Forbidden' });

    await expect(
      app
        .service('agent-configs')
        .create({ label: 'Blank Cursor', sdk: 'cursor' }, params(nonOwner))
    ).rejects.toMatchObject({ name: 'Forbidden' });

    await expect(
      app
        .service('agent-configs')
        .create({ label: 'Blank Antigravity', sdk: 'antigravity' }, params(nonOwner))
    ).rejects.toMatchObject({ name: 'Forbidden' });

    await expect(
      app.service('agent-configs').create({ label: 'Blank Codex', sdk: 'codex' }, params(nonOwner))
    ).rejects.toMatchObject({ name: 'Forbidden' });
  });

  it('rejects non-owner patching an existing config to a blank api_key, but allows label edits', async () => {
    const created = await app
      .service('agent-configs')
      .create({ label: 'Keyed', sdk: 'claude', api_key: 'sk-ant-valid' }, params(nonOwner));

    const renamed = await app
      .service('agent-configs')
      .patch(created.id, { label: 'Renamed' }, params(nonOwner));
    expect(renamed.label).toBe('Renamed');

    await expect(
      app.service('agent-configs').patch(created.id, { api_key: '   ' }, params(nonOwner))
    ).rejects.toMatchObject({ name: 'Forbidden' });
  });

  it('allows non-owner creating mock config without an api_key', async () => {
    const created = await app
      .service('agent-configs')
      .create({ label: 'Mock', sdk: 'mock' }, params(nonOwner));
    expect(created.sdk).toBe('mock');
  });
});
