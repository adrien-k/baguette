import { describe, it, expect, beforeEach } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb } from '../../test-utils/db.js';
import { registerMcpClientsService } from '../feathers/mcp-clients.service.js';
import { requirePublicService } from '../feathers/public-services.js';
import { decrypt } from '../../lib/encrypt.js';
import { findMcpClientAuth } from '../mcp-auth.js';

const db = createTestDb();
const params = (user) => ({ provider: 'rest', user });

function makeApp() {
  const app = feathers();
  app.set('db', db);
  registerMcpClientsService(app);
  return app;
}

let app;
let alice;
let bob;

beforeEach(async () => {
  await db('users').insert([
    { github_id: 1, username: 'alice', status: 'approved' },
    { github_id: 2, username: 'bob', status: 'approved' },
  ]);
  alice = await db('users').where({ username: 'alice' }).first();
  bob = await db('users').where({ username: 'bob' }).first();
  app = makeApp();
  await app.setup();
});

describe('mcp-clients', () => {
  it('is reachable from the browser client', () => {
    const context = { path: 'mcp-clients', params: { provider: 'rest' }, method: 'find' };
    expect(requirePublicService(context)).toBe(context);
  });

  it('creates a client with a one-time token and masks it later', async () => {
    const created = await app.service('mcp-clients').create({ label: 'Cursor' }, params(alice));
    expect(created.token).toMatch(/^bgmcp_/);
    expect(created.endpoint).toContain('/api/mcp');
    expect(created.read_only).toBe(false);
    expect(created.allowed_repo_ids).toBeNull();

    const listed = await app.service('mcp-clients').find(params(alice));
    expect(listed.data).toHaveLength(1);
    expect(listed.data[0].token).toBeFalsy();
    expect(listed.data[0].token_configured).toBe(true);
    expect(listed.data[0].label).toBe('Cursor');

    const row = await db('user_mcp_clients').where({ id: created.id }).first();
    expect(decrypt(row.token_encrypted)).toBe(created.token);
  });

  it('scopes rows to the owner', async () => {
    const created = await app.service('mcp-clients').create({ label: 'Mine' }, params(alice));
    await expect(app.service('mcp-clients').get(created.id, params(bob))).rejects.toMatchObject({
      name: 'NotFound',
    });
    const bobList = await app.service('mcp-clients').find(params(bob));
    expect(bobList.data).toHaveLength(0);
  });

  it('rejects duplicate labels for the same user', async () => {
    await app.service('mcp-clients').create({ label: 'Cursor' }, params(alice));
    await expect(
      app.service('mcp-clients').create({ label: 'cursor' }, params(alice))
    ).rejects.toThrow(/already in use/);
  });

  it('stores repo scope and read-only', async () => {
    const created = await app
      .service('mcp-clients')
      .create({ label: 'CI', allowed_repo_ids: [3, 5], read_only: true }, params(alice));
    expect(created.allowed_repo_ids).toEqual([3, 5]);
    expect(created.read_only).toBe(true);
    const patched = await app
      .service('mcp-clients')
      .patch(created.id, { allowed_repo_ids: null, read_only: false }, params(alice));
    expect(patched.allowed_repo_ids).toBeNull();
    expect(patched.read_only).toBe(false);
  });

  it('regenerates a token', async () => {
    const created = await app.service('mcp-clients').create({ label: 'A' }, params(alice));
    const first = created.token;
    const next = await app.service('mcp-clients').generateToken({ id: created.id }, params(alice));
    expect(next.token).toMatch(/^bgmcp_/);
    expect(next.token).not.toBe(first);
    const auth = await findMcpClientAuth(db, next.token);
    expect(auth.client.id).toBe(created.id);
    expect(await findMcpClientAuth(db, first)).toBeNull();
  });
});
