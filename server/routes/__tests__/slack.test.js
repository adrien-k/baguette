/**
 * Slack HTTP account-link routes.
 */
import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { sign } from 'cookie-signature';
import { feathers } from 'feathers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../../test-utils/db.js';

const slack = vi.hoisted(() => ({ getUserInfo: vi.fn() }));
vi.mock('../../services/slack/slack.js', async (importOriginal) => ({
  ...(await importOriginal()),
  ...slack,
}));

import createSlackRoutes from '../slack.js';
import { unlessFeathersApiRoute } from '../../lib/unless-feathers-api-route.js';
import { registerSlackService } from '../../services/feathers/slack.service.js';
import { signSlackToken } from '../../services/slack/slack-auth.js';
import { insertSlackApp, insertUser } from '../../services/__tests__/slack-test-helpers.js';

const db = createTestDb();
const COOKIE_SECRET = 'test-cookie-secret';

let server;
let baseUrl;

beforeEach(async () => {
  const app = feathers();
  app.set('db', db);
  registerSlackService(app);
  app.use('users', {
    async get(id) {
      return db('users').where({ id }).first();
    },
  });

  const web = express();
  web.use(cookieParser(COOKIE_SECRET));
  // Same chain as server/index.js: global parsers skip /api/* so Feathers can read raw streams.
  web.use(unlessFeathersApiRoute(express.json({ strict: false })));
  web.use(unlessFeathersApiRoute(express.urlencoded({ extended: true })));
  web.use(createSlackRoutes(app));
  server = http.createServer(web);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  slack.getUserInfo.mockReset().mockResolvedValue({ id: 'U1', name: 'Jan' });
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const cookieFor = (userId) => `userId=s%3A${sign(String(userId), COOKIE_SECRET)}`;
const csrfCookieFor = (nonce) => `slack_link_csrf=s%3A${sign(String(nonce), COOKIE_SECRET)}`;

function extractCsrf(getRes, html) {
  const setCookies = getRes.headers.getSetCookie?.() ?? [];
  const csrfSetCookie = setCookies.find((c) => c.startsWith('slack_link_csrf='));
  const cookiePair = csrfSetCookie ? csrfSetCookie.split(';')[0] : null;
  const match = html.match(/<input type="hidden" name="csrf" value="([^"]+)">/);
  return { cookiePair, csrfSetCookie, csrfValue: match?.[1] ?? null };
}

const get = (path, { userId } = {}) =>
  fetch(`${baseUrl}${path}`, {
    redirect: 'manual',
    headers: userId ? { cookie: cookieFor(userId) } : {},
  });

describe('linking a Slack account', () => {
  const linkToken = (appId = 1, slackUser = 'U1') =>
    signSlackToken({ slack_app_id: appId, slack_user_id: slackUser });

  const confirm = (token, { userId, csrfCookie, csrfBody } = {}) => {
    const cookies = [];
    if (userId) cookies.push(cookieFor(userId));
    if (csrfCookie) cookies.push(csrfCookie);
    const params = new URLSearchParams({ token });
    if (csrfBody !== undefined) params.set('csrf', csrfBody);
    return fetch(`${baseUrl}/api/slack/link`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(cookies.length > 0 ? { cookie: cookies.join('; ') } : {}),
      },
      body: params.toString(),
    });
  };

  const getAndConfirm = async (token, { userId } = {}) => {
    const getRes = await get(`/api/slack/link?token=${token}`, { userId });
    const html = await getRes.text();
    const { cookiePair, csrfValue } = extractCsrf(getRes, html);
    return confirm(token, { userId, csrfCookie: cookiePair, csrfBody: csrfValue });
  };

  describe('GET: the confirmation page', () => {
    it('says whose Slack account is being connected, and links nothing yet', async () => {
      const userId = await insertUser(db, { username: 'alice' });
      const appId = await insertSlackApp(db);
      const res = await get(`/api/slack/link?token=${linkToken(appId)}`, { userId });

      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('Connect your Slack account?');
      expect(html).toContain('Jan (U1)');
      expect(html).toContain('alice');
      expect(html).toContain('<form method="post" action="/api/slack/link">');
      const { csrfSetCookie, csrfValue } = extractCsrf(res, html);
      expect(csrfSetCookie).toBeTruthy();
      expect(csrfSetCookie).toContain('HttpOnly');
      expect(csrfSetCookie).toContain('SameSite=Lax');
      expect(csrfValue).toBeTruthy();
      expect(await db('slack_user_links')).toHaveLength(0);
    });

    it('falls back to the Slack id when the name is unknown', async () => {
      const userId = await insertUser(db);
      const appId = await insertSlackApp(db);
      slack.getUserInfo.mockRejectedValue(new Error('missing_scope'));
      const html = await (
        await get(`/api/slack/link?token=${linkToken(appId, 'U7')}`, { userId })
      ).text();
      expect(html).toContain('<strong>U7</strong>');
    });

    it('asks you to log in first', async () => {
      const appId = await insertSlackApp(db);
      const res = await get(`/api/slack/link?token=${linkToken(appId)}`);
      expect(res.status).toBe(401);
    });

    it('rejects an expired, invalid or orphaned link', async () => {
      const userId = await insertUser(db);
      expect((await get('/api/slack/link?token=junk', { userId })).status).toBe(400);
      expect((await get('/api/slack/link', { userId })).status).toBe(400);
      expect(
        (await get(`/api/slack/link?token=${signSlackToken({ slack_app_id: 1 })}`, { userId }))
          .status
      ).toBe(400);
      expect((await get(`/api/slack/link?token=${linkToken(9999)}`, { userId })).status).toBe(400);
    });

    it('does not accept an account that is not approved yet', async () => {
      const userId = await insertUser(db, { status: 'pending' });
      const appId = await insertSlackApp(db);
      expect((await get(`/api/slack/link?token=${linkToken(appId)}`, { userId })).status).toBe(401);
    });
  });

  describe('POST: confirming', () => {
    it('links the Slack user to the logged-in Baguette user', async () => {
      const userId = await insertUser(db);
      const appId = await insertSlackApp(db);
      const res = await getAndConfirm(linkToken(appId), { userId });

      expect(res.status).toBe(200);
      expect(await res.text()).toContain('Slack connected');
      const clearedCookie = (res.headers.getSetCookie?.() ?? []).find((c) =>
        c.startsWith('slack_link_csrf=')
      );
      expect(clearedCookie).toBeTruthy();
      expect(clearedCookie).toContain('Expires=Thu, 01 Jan 1970');
      expect(await db('slack_user_links')).toEqual([
        expect.objectContaining({ integration_id: appId, slack_user_id: 'U1', user_id: userId }),
      ]);
    });

    it('moves an existing link to the new account instead of duplicating it', async () => {
      const first = await insertUser(db);
      const second = await insertUser(db);
      const appId = await insertSlackApp(db);
      await getAndConfirm(linkToken(appId), { userId: first });
      await getAndConfirm(linkToken(appId), { userId: second });

      const links = await db('slack_user_links');
      expect(links).toHaveLength(1);
      expect(links[0].user_id).toBe(second);
    });

    it('needs a login, and links nothing without one', async () => {
      const appId = await insertSlackApp(db);
      expect((await confirm(linkToken(appId))).status).toBe(401);
      expect(await db('slack_user_links')).toHaveLength(0);
    });

    it('rejects an expired or invalid token', async () => {
      const userId = await insertUser(db);
      const nonce = 'test-csrf-nonce';
      const opts = { userId, csrfCookie: csrfCookieFor(nonce), csrfBody: nonce };
      expect((await confirm('junk', opts)).status).toBe(400);
      expect((await confirm('', opts)).status).toBe(400);
      expect(await db('slack_user_links')).toHaveLength(0);
    });

    it('does not link an account that is not approved yet', async () => {
      const userId = await insertUser(db, { status: 'pending' });
      const appId = await insertSlackApp(db);
      expect((await confirm(linkToken(appId), { userId })).status).toBe(401);
      expect(await db('slack_user_links')).toHaveLength(0);
    });

    it('rejects POST without CSRF nonce cookie or body with 403', async () => {
      const userId = await insertUser(db);
      const appId = await insertSlackApp(db);
      const token = linkToken(appId);

      expect((await confirm(token, { userId })).status).toBe(403);
      expect((await confirm(token, { userId, csrfBody: 'some-nonce' })).status).toBe(403);
      expect(
        (await confirm(token, { userId, csrfCookie: csrfCookieFor('some-nonce') })).status
      ).toBe(403);
      expect(
        (
          await confirm(token, {
            userId,
            csrfCookie: csrfCookieFor('nonce-a'),
            csrfBody: 'nonce-b',
          })
        ).status
      ).toBe(403);
      expect(await db('slack_user_links')).toHaveLength(0);
    });

    it('clears the CSRF cookie on POST so subsequent browser submits without it return 403', async () => {
      const userId = await insertUser(db);
      const appId = await insertSlackApp(db);
      const token = linkToken(appId);

      const getRes = await get(`/api/slack/link?token=${token}`, { userId });
      const { cookiePair, csrfValue } = extractCsrf(getRes, await getRes.text());

      const firstPost = await confirm(token, {
        userId,
        csrfCookie: cookiePair,
        csrfBody: csrfValue,
      });
      expect(firstPost.status).toBe(200);
      const clearedCookie = (firstPost.headers.getSetCookie?.() ?? []).find((c) =>
        c.startsWith('slack_link_csrf=')
      );
      expect(clearedCookie).toContain('Expires=Thu, 01 Jan 1970');

      const postAfterClear = await confirm(token, {
        userId,
        csrfBody: csrfValue,
      });
      expect(postAfterClear.status).toBe(403);
    });
  });

  describe('cookieAuthMiddleware integration', () => {
    it('prefers req.user and blocks req.pendingUser even if signedCookies.userId is set', async () => {
      const pendingId = await insertUser(db, { status: 'pending' });
      const approvedId = await insertUser(db, { status: 'approved', username: 'preloaded' });
      const appId = await insertSlackApp(db);
      const token = linkToken(appId);

      const app = feathers();
      app.set('db', db);
      registerSlackService(app);
      app.use('users', {
        async get(id) {
          return db('users').where({ id }).first();
        },
      });

      const web = express();
      web.use(cookieParser(COOKIE_SECRET));
      web.use((req, _res, next) => {
        if (req.headers['x-test-auth'] === 'pending') {
          req.pendingUser = { id: pendingId, status: 'pending' };
        } else if (req.headers['x-test-auth'] === 'approved') {
          req.user = { id: approvedId, status: 'approved', username: 'preloaded' };
        }
        next();
      });
      web.use(createSlackRoutes(app));

      const localServer = http.createServer(web);
      await new Promise((resolve) => localServer.listen(0, '127.0.0.1', resolve));
      const localUrl = `http://127.0.0.1:${localServer.address().port}`;
      try {
        // Even if signedCookies.userId points to an approved user, req.pendingUser must block.
        const pendingRes = await fetch(`${localUrl}/api/slack/link?token=${token}`, {
          headers: { cookie: cookieFor(approvedId), 'x-test-auth': 'pending' },
        });
        expect(pendingRes.status).toBe(401);

        // req.user is used directly without needing signedCookies.userId.
        const approvedRes = await fetch(`${localUrl}/api/slack/link?token=${token}`, {
          headers: { 'x-test-auth': 'approved' },
        });
        expect(approvedRes.status).toBe(200);
        expect(await approvedRes.text()).toContain('preloaded');
      } finally {
        await new Promise((resolve) => localServer.close(resolve));
      }
    });
  });
});
