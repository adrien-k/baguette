import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from '../../test-utils/db.js';
import { encrypt } from '../../lib/encrypt.js';
import { findMcpClientAuth, findUserByMcpToken } from '../mcp-auth.js';

const db = createTestDb();

describe('mcp-auth', () => {
  let userId;

  beforeEach(async () => {
    const [id] = await db('users').insert({
      github_id: Date.now(),
      username: 'mcp-test',
      status: 'approved',
    });
    userId = id;
  });

  it('finds client and user by valid MCP token', async () => {
    const token = 'bgmcp_test_token_value';
    const [clientId] = await db('user_mcp_clients').insert({
      user_id: userId,
      label: 'Cursor',
      token_encrypted: encrypt(token),
      read_only: 1,
      allowed_repo_ids_json: JSON.stringify([2]),
    });
    const auth = await findMcpClientAuth(db, token);
    expect(auth?.user?.id).toBe(userId);
    expect(auth?.client?.id).toBe(clientId);
    expect(auth?.client?.label).toBe('Cursor');
    expect(auth?.client?.read_only).toBe(true);
    expect(await findUserByMcpToken(db, token)).toEqual({ id: userId, status: 'approved' });
  });

  it('returns null for wrong token', async () => {
    await db('user_mcp_clients').insert({
      user_id: userId,
      label: 'Cursor',
      token_encrypted: encrypt('bgmcp_real'),
      read_only: 0,
    });
    expect(await findMcpClientAuth(db, 'bgmcp_wrong')).toBeNull();
  });

  it('distinguishes multiple clients for the same user', async () => {
    await db('user_mcp_clients').insert([
      {
        user_id: userId,
        label: 'A',
        token_encrypted: encrypt('bgmcp_aaa'),
        read_only: 0,
      },
      {
        user_id: userId,
        label: 'B',
        token_encrypted: encrypt('bgmcp_bbb'),
        read_only: 1,
      },
    ]);
    const a = await findMcpClientAuth(db, 'bgmcp_aaa');
    const b = await findMcpClientAuth(db, 'bgmcp_bbb');
    expect(a.client.label).toBe('A');
    expect(b.client.label).toBe('B');
    expect(b.client.read_only).toBe(true);
  });
});
