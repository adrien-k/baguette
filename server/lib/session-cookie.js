import crypto from 'crypto';
import { ENCRYPTION_KEY, PUBLIC_HOST } from '../config.js';

export const SESSION_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Host-only session cookie. Not `userId` — the preview proxy strips that name. */
export const SESSION_COOKIE_NAME = 'baguette_session';

export function sessionCookieOptions({ maxAge } = {}) {
  const options = {
    signed: false,
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookieHost(),
    path: '/',
  };
  if (maxAge != null) options.maxAge = maxAge;
  return options;
}

export function readSessionCookieValue(cookies) {
  const value = cookies?.[SESSION_COOKIE_NAME];
  return typeof value === 'string' && value ? value : undefined;
}

export function setSessionCookie(res, cookieValue, { maxAge } = {}) {
  res.cookie(SESSION_COOKIE_NAME, cookieValue, sessionCookieOptions({ maxAge }));
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE_NAME, sessionCookieOptions());
}

export const SESSION_COOKIE_KEY = Buffer.from(
  crypto.hkdfSync('sha256', ENCRYPTION_KEY, '', 'baguette-session-cookie', 32)
);

export const WEBAUTHN_CHALLENGE_KEY = Buffer.from(
  crypto.hkdfSync('sha256', ENCRYPTION_KEY, '', 'baguette-webauthn-challenge', 32)
);

export function isSecureCookieHost(publicHost = PUBLIC_HOST) {
  return String(publicHost || '').startsWith('https://');
}

export function signSessionCookie({ userId, sessionId, maxAgeMs = SESSION_COOKIE_MAX_AGE_MS }) {
  const payload = {
    u: String(userId),
    s: String(sessionId),
    e: Date.now() + maxAgeMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_COOKIE_KEY).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionCookie(rawValue) {
  if (typeof rawValue !== 'string' || !rawValue) return null;
  const dotIdx = rawValue.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = rawValue.slice(0, dotIdx);
  const sig = rawValue.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_COOKIE_KEY)
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed.u !== 'string' ||
      !parsed.u ||
      typeof parsed.s !== 'string' ||
      !parsed.s ||
      typeof parsed.e !== 'number' ||
      !Number.isFinite(parsed.e)
    ) {
      return null;
    }
    if (Date.now() > parsed.e) return null;
    return {
      userId: parsed.u,
      sessionId: parsed.s,
      exp: parsed.e,
    };
  } catch {
    return null;
  }
}

export async function createUserSession(db, userId, { maxAgeMs = SESSION_COOKIE_MAX_AGE_MS } = {}) {
  const sessionId = crypto.randomUUID();
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + maxAgeMs).toISOString();
  await db('user_sessions').insert({
    id: sessionId,
    user_id: Number(userId),
    created_at: createdAt,
    expires_at: expiresAt,
    revoked_at: null,
  });
  const cookieValue = signSessionCookie({ userId, sessionId, maxAgeMs });
  return { sessionId, cookieValue, expiresAt, maxAgeMs };
}

export async function verifyActiveUserSession(db, rawCookie) {
  const parsed = verifySessionCookie(rawCookie);
  if (!parsed) return null;
  const row = await db('user_sessions').where({ id: parsed.sessionId }).first();
  if (!row) return null;
  if (Number(row.user_id) !== Number(parsed.userId)) return null;
  if (row.revoked_at != null) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return {
    userId: parsed.userId,
    sessionId: parsed.sessionId,
    exp: parsed.exp,
  };
}

export async function revokeUserSession(db, rawCookie) {
  const parsed = verifySessionCookie(rawCookie);
  if (!parsed) return false;
  await db('user_sessions')
    .where({ id: parsed.sessionId })
    .whereNull('revoked_at')
    .update({ revoked_at: new Date().toISOString() });
  return true;
}
