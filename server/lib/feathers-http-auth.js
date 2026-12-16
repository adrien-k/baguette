import { parseCookie } from 'cookie';
import defaultDb from '../db.js';
import { clientIpFrom } from './client-ip.js';
import { isApprovedUser } from '../../shared/user-status.js';
import { readSessionCookieValue, verifyActiveUserSession } from './session-cookie.js';

/** Client IP from a Web Fetch API Headers object (Feathers HTTP handler). */
export function getClientIpFromHeaders(headers) {
  return clientIpFrom(headers.get('x-forwarded-for'), '');
}

/**
 * Feathers HTTP middleware: signed userId cookie → params.user (approved users only).
 * A signed-in but unapproved identity is surfaced as params.pendingUser and never as
 * params.user, so service hooks (requireUser etc.) treat pending accounts as
 * unauthenticated — mirroring the Express req.user / req.pendingUser split.
 */
export function createFeathersCookieAuth(feathersApp) {
  return async (context, next) => {
    const headerIp = getClientIpFromHeaders(context.request.headers);
    context.params = {
      ...context.params,
      clientIp: context.params.clientIp || headerIp,
    };

    // Defensive: an unapproved identity handed in via params must be demoted before any
    // service hook can mistake it for an authenticated user.
    if (context.params.user && !isApprovedUser(context.params.user)) {
      context.params.pendingUser = context.params.user;
      delete context.params.user;
    }
    if (isApprovedUser(context.params.user)) {
      return next();
    }

    const cookieHeader = context.request.headers.get('cookie') || '';
    const cookies = parseCookie(cookieHeader);
    const rawCookie = readSessionCookieValue(cookies);
    if (!rawCookie) {
      return next();
    }

    try {
      const db = feathersApp.get?.('db') ?? defaultDb;
      const session = await verifyActiveUserSession(db, rawCookie);
      if (!session) {
        return next();
      }
      context.params.sessionId = session.sessionId;
      const user = await feathersApp.service('users').get(session.userId, {});
      if (isApprovedUser(user)) {
        context.params.user = user;
      } else if (user) {
        context.params.pendingUser = user;
      }
    } catch {
      // ignore invalid session cookie
    }

    return next();
  };
}
