import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createTestDb } from '../../test-utils/db.js';

vi.mock('../../config.js', () => ({
  PUBLIC_HOST: 'https://baguette.example.com',
  TRUST_PROXY_HOPS: 1,
  ENCRYPTION_KEY: 'test-encryption-key-at-least-32-chars',
}));

const dbMock = vi.hoisted(() => ({ current: null }));
function dbFacade(table) {
  return dbMock.current(table);
}
dbFacade.transaction = (...args) => dbMock.current.transaction(...args);
dbFacade.raw = (...args) => dbMock.current.raw(...args);
dbFacade.fn = { now: (...args) => dbMock.current.fn.now(...args) };
vi.mock('../../db.js', () => ({ default: dbFacade }));

vi.mock('../../lib/instance-settings.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getGithubAppConfig: vi.fn(async () => ({
      configured: true,
      client_id: 'cid',
      client_secret: 'csec',
      install_url: 'https://github.com/apps/test/installations/new',
    })),
  };
});

import {
  SESSION_COOKIE_KEY,
  WEBAUTHN_CHALLENGE_KEY,
  isSecureCookieHost,
  signSessionCookie,
  verifySessionCookie,
} from '../session-cookie.js';
import { buildPasskeyChallengeSetCookie, buildPasskeyChallengeClearCookie } from '../webauthn.js';
import { createAuthRoutes } from '../../routes/auth.js';
import { MANIFEST_RETURN_COOKIE, MANIFEST_STATE_COOKIE } from '../../lib/github-app-manifest.js';

const db = createTestDb();

describe('HKDF key separation and Secure cookies on https:// PUBLIC_HOST', () => {
  beforeEach(() => {
    dbMock.current = db;
  });

  it('derives distinct 32-byte HKDF keys for session cookies and WebAuthn challenges', () => {
    expect(SESSION_COOKIE_KEY).toHaveLength(32);
    expect(WEBAUTHN_CHALLENGE_KEY).toHaveLength(32);
    expect(SESSION_COOKIE_KEY.equals(WEBAUTHN_CHALLENGE_KEY)).toBe(false);
    expect(isSecureCookieHost()).toBe(true);
  });

  it('signs and verifies session cookies and rejects tampered or expired tokens', () => {
    const token = signSessionCookie({ userId: 42, sessionId: 'sess-1', maxAgeMs: 60_000 });
    expect(verifySessionCookie(token)).toMatchObject({ userId: '42', sessionId: 'sess-1' });

    const [encoded, sig] = token.split('.');
    const tampered = `${encoded}.${sig.slice(0, -1)}${sig.endsWith('a') ? 'b' : 'a'}`;
    expect(verifySessionCookie(tampered)).toBeNull();

    const expired = signSessionCookie({ userId: 42, sessionId: 'sess-1', maxAgeMs: -1 });
    expect(verifySessionCookie(expired)).toBeNull();
  });

  it('includes Secure flag on WebAuthn challenge Set-Cookie and Clear-Cookie when PUBLIC_HOST is https://', () => {
    const setCookie = buildPasskeyChallengeSetCookie({
      challenge: 'c1',
      purpose: 'login',
    });
    const clearCookie = buildPasskeyChallengeClearCookie();
    expect(setCookie).toContain('Secure');
    expect(clearCookie).toContain('Secure');
  });

  it('includes Secure flag on auth cookies (baguette_session, auth_redirect, github_oauth_state, manifest cookies) when PUBLIC_HOST is https://', async () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser('test-cookie-secret'));
    app.use((req, _res, next) => {
      req.user = { id: 1, admin: true, status: 'approved' };
      next();
    });
    app.use(
      createAuthRoutes({
        service: () => ({
          create: vi.fn(async (d, params = {}) => {
            const trx = params.transaction?.trx ?? db;
            const [id] = await trx('users').insert({
              github_id: d.github_id ?? null,
              username: d.username,
              status: d.status ?? 'approved',
              admin: d.admin ? 1 : 0,
              owner: d.owner ? 1 : 0,
            });
            return { id, ...d };
          }),
        }),
      })
    );

    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      const bootstrapRes = await fetch(`${baseUrl}/auth/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(bootstrapRes.status).toBe(200);
      expect(bootstrapRes.headers.get('set-cookie')).toContain('Secure');

      const ghRes = await fetch(`${baseUrl}/auth/github?redirectTo=%2Fsessions`, {
        redirect: 'manual',
      });
      const ghCookies = ghRes.headers.getSetCookie();
      expect(ghCookies.find((c) => c.startsWith('auth_redirect='))).toContain('Secure');
      expect(ghCookies.find((c) => c.startsWith('github_oauth_state='))).toContain('Secure');

      const manifestRes = await fetch(`${baseUrl}/auth/github/manifest?return_to=%2Fsettings`);
      const manifestCookies = manifestRes.headers.getSetCookie();
      expect(manifestCookies.find((c) => c.startsWith(`${MANIFEST_STATE_COOKIE}=`))).toContain(
        'Secure'
      );
      expect(manifestCookies.find((c) => c.startsWith(`${MANIFEST_RETURN_COOKIE}=`))).toContain(
        'Secure'
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
