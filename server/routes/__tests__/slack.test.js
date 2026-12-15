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
const get = (path, { userId } = {}) =>
  fetch(`${baseUrl}${path}`, {
    redirect: 'manual',
    headers: userId ? { cookie: cookieFor(userId) } : {},
  });

describe('linking a Slack account', () => {
  const linkToken = (appId = 1, slackUser = 'U1') =>
    signSlackToken({ slack_app_id: appId, slack_user_id: slackUser });

  const confirm = (token, { userId } = {}) =>
    fetch(`${baseUrl}/api/slack/link`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(userId ? { cookie: cookieFor(userId) } : {}),
      },
      body: new URLSearchParams({ token }).toString(),
    });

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
      const res = await confirm(linkToken(appId), { userId });

      expect(res.status).toBe(200);
      expect(await res.text()).toContain('Slack connected');
      expect(await db('slack_user_links')).toEqual([
        expect.objectContaining({ integration_id: appId, slack_user_id: 'U1', user_id: userId }),
      ]);
    });

    it('moves an existing link to the new account instead of duplicating it', async () => {
      const first = await insertUser(db);
      const second = await insertUser(db);
      const appId = await insertSlackApp(db);
      await confirm(linkToken(appId), { userId: first });
      await confirm(linkToken(appId), { userId: second });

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
      expect((await confirm('junk', { userId })).status).toBe(400);
      expect((await confirm('', { userId })).status).toBe(400);
      expect(await db('slack_user_links')).toHaveLength(0);
    });

    it('does not link an account that is not approved yet', async () => {
      const userId = await insertUser(db, { status: 'pending' });
      const appId = await insertSlackApp(db);
      expect((await confirm(linkToken(appId), { userId })).status).toBe(401);
      expect(await db('slack_user_links')).toHaveLength(0);
    });
  });
});
