import { PUBLIC_HOST } from '../config.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const EXEMPT_POST_PATHS = new Set(['/api/mcp']);

/**
 * Protects cookie-authenticated state-changing endpoints against same-site subdomain CSRF
 * (e.g. untrusted preview devservers at `session-*.<domain>`).
 */
function requestHostname(req) {
  const host = req.headers?.host ?? req.hostname;
  if (!host) return null;
  try {
    return new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Same-origin with PUBLIC_HOST, or with the Host this request actually hit (nested preview). */
export function originIsAllowed(origin, allowedOrigin, req) {
  if (origin === allowedOrigin) return true;
  try {
    const originUrl = new URL(origin);
    const reqHost = requestHostname(req);
    if (!reqHost) return false;
    const publicScheme = new URL(allowedOrigin).protocol;
    return originUrl.protocol === publicScheme && originUrl.hostname.toLowerCase() === reqHost;
  } catch {
    return false;
  }
}

export function createOriginCheckMiddleware({ publicHost = PUBLIC_HOST } = {}) {
  const allowedOrigin = new URL(publicHost).origin;

  return function originCheckMiddleware(req, res, next) {
    const method = req.method?.toUpperCase();
    if (SAFE_METHODS.has(method)) {
      return next();
    }

    const requestPath = req.path ?? req.url?.split('?')[0];
    if (method === 'POST' && EXEMPT_POST_PATHS.has(requestPath)) {
      return next();
    }

    const origin = req.headers?.origin;
    if (origin !== undefined) {
      if (!originIsAllowed(origin, allowedOrigin, req)) {
        return res.status(403).json({ error: 'Cross-origin request forbidden' });
      }
      return next();
    }

    const secFetchSite = req.headers?.['sec-fetch-site'];
    if (secFetchSite !== undefined) {
      const normalized = String(secFetchSite).trim().toLowerCase();
      if (normalized === 'cross-site' || normalized === 'same-site') {
        return res.status(403).json({ error: 'Cross-origin request forbidden' });
      }
    }

    return next();
  };
}
