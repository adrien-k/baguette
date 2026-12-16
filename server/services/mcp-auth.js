import crypto from 'crypto';
import { decrypt } from '../lib/encrypt.js';

function timingSafeEqualStrings(a, b) {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Resolve the MCP client (and owning user) for an inbound Bearer token.
 * Scans stored client tokens (fine for self-hosted scale).
 *
 * @returns {Promise<{ user: { id: number, status: string }, client: object } | null>}
 */
export async function findMcpClientAuth(db, token) {
  if (!token) return null;
  const rows = await db('user_mcp_clients')
    .join('users', 'users.id', 'user_mcp_clients.user_id')
    .whereNotNull('user_mcp_clients.token_encrypted')
    .select(
      'users.id as user_id',
      'users.status',
      'user_mcp_clients.id as client_id',
      'user_mcp_clients.label',
      'user_mcp_clients.token_encrypted',
      'user_mcp_clients.allowed_repo_ids_json',
      'user_mcp_clients.read_only'
    );
  for (const row of rows) {
    try {
      const stored = decrypt(row.token_encrypted);
      if (timingSafeEqualStrings(stored, token)) {
        return {
          user: { id: row.user_id, status: row.status },
          client: {
            id: row.client_id,
            user_id: row.user_id,
            label: row.label,
            allowed_repo_ids_json: row.allowed_repo_ids_json,
            read_only: !!row.read_only,
          },
        };
      }
    } catch {
      /* skip corrupt row */
    }
  }
  return null;
}

/** @deprecated Use findMcpClientAuth — kept for tests that only need the user id. */
export async function findUserByMcpToken(db, token) {
  const auth = await findMcpClientAuth(db, token);
  return auth?.user ?? null;
}

export function parseBearerToken(req) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}
