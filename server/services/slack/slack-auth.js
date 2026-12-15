/** Expiring tokens for the Slack account-link flow. */
import { encrypt, decrypt } from '../../lib/encrypt.js';

const TOKEN_TTL_MS = 1000 * 60 * 30;

/** Opaque URL-safe token (account-link) that expires after 30 minutes. */
export function signSlackToken(payload) {
  const raw = encrypt(JSON.stringify({ ...payload, exp: Date.now() + TOKEN_TTL_MS }));
  return Buffer.from(raw).toString('base64url');
}

/** The payload of a token from `signSlackToken`, or null if it is invalid or expired. */
export function readSlackToken(token) {
  try {
    const parsed = JSON.parse(decrypt(Buffer.from(String(token), 'base64url').toString()));
    if (!parsed?.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}
