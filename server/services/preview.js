import crypto from 'crypto';
import { ENCRYPTION_KEY } from '../config.js';
import { resolveSessionSubdomainPublicUrl } from '../lib/public-host.js';

const TTL_MS = 5 * 60 * 1000; // 5 minutes
const DEFAULT_COOKIE_TTL_MS = 60 * 60 * 1000; // 1 hour

const PROXY_TOKEN_KEY = Buffer.from(
  crypto.hkdfSync('sha256', ENCRYPTION_KEY, '', 'baguette-proxy-token', 32)
);
const PROXY_COOKIE_KEY = Buffer.from(
  crypto.hkdfSync('sha256', ENCRYPTION_KEY, '', 'baguette-proxy-cookie', 32)
);

function _sign(payload, key) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function _verify(token, key, expectedHostname) {
  if (typeof token !== 'string') throw new Error('Invalid token format');
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx < 0) throw new Error('Invalid token format');
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expected = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new Error('Invalid signature');
  }
  const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  const normalizedExpected = String(expectedHostname || '').toLowerCase();
  if (!normalizedExpected || payload.h !== normalizedExpected) {
    throw new Error('Token host mismatch');
  }
  if (typeof payload.e !== 'number' || Date.now() > payload.e) {
    throw new Error('Token expired');
  }
  return payload;
}

/** Signs a short-lived token containing the user ID and target hostname for proxy authentication. */
export function signProxyToken(userId, targetHostname) {
  const host = String(targetHostname || '').toLowerCase();
  if (!host) throw new Error('Target hostname is required');
  return _sign({ u: userId, h: host, e: Date.now() + TTL_MS }, PROXY_TOKEN_KEY);
}

/** Verifies a proxy token against the expected hostname and returns the userId. */
export function verifyProxyToken(token, expectedHostname) {
  return _verify(token, PROXY_TOKEN_KEY, expectedHostname).u;
}

/** Signs a proxy session cookie value bound to a specific target hostname. */
export function signProxyCookie(userId, targetHostname, ttlMs = DEFAULT_COOKIE_TTL_MS) {
  const host = String(targetHostname || '').toLowerCase();
  if (!host) throw new Error('Target hostname is required');
  return _sign({ u: userId, h: host, e: Date.now() + ttlMs }, PROXY_COOKIE_KEY);
}

/** Verifies a proxy session cookie value against the expected hostname, returning userId or null. */
export function verifyProxyCookie(cookieValue, expectedHostname) {
  if (!cookieValue || !expectedHostname) return null;
  try {
    const payload = _verify(cookieValue, PROXY_COOKIE_KEY, expectedHostname);
    return payload.u ?? null;
  } catch {
    return null;
  }
}

const SESSION_PREFIX = 'session-';

export function buildSessionHostname(base, suffix) {
  return base.startsWith('www.') ? `${suffix}.${base.slice(4)}` : `${suffix}.${base}`;
}

/** Returns the preview subdomain URL for a session (portal or single-service). e.g. https://session-abc123.example.com/ */
export function getPreviewHost(shortId) {
  const url = new URL(resolveSessionSubdomainPublicUrl());
  url.hostname = buildSessionHostname(url.hostname, `${SESSION_PREFIX}${shortId}`);
  return url.toString();
}

/** Returns the preview subdomain URL for a named service. e.g. https://session-abc123-api.example.com/ */
export function getServicePreviewHost(shortId, serviceName) {
  const url = new URL(resolveSessionSubdomainPublicUrl());
  url.hostname = buildSessionHostname(url.hostname, `${SESSION_PREFIX}${shortId}-${serviceName}`);
  return url.toString();
}

/**
 * Extract session shortId (and optional service name) from a Host header.
 * Returns { shortId, serviceName } or null if not a session subdomain.
 * serviceName is null for the portal / single-service subdomain.
 * Short ids are lowercase alphanumerics; older sessions carry 8-char hex ids,
 * both matched by `[a-z0-9]{4,}`.
 */
export function extractSessionIdFromHost(host) {
  const match = String(host)
    .toLowerCase()
    .match(new RegExp(`^${SESSION_PREFIX}([a-z0-9]{4,})(?:-([a-z0-9][a-z0-9-]*))?\\.`));
  if (!match) return null;
  return { shortId: match[1], serviceName: match[2] ?? null };
}
