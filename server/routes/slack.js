import crypto from 'node:crypto';
import express, { Router } from 'express';
import { isApprovedUser } from '../../shared/user-status.js';
import { PUBLIC_HOST } from '../config.js';
import { readSlackToken } from '../services/slack/slack-auth.js';
import { slackUserName } from '../services/slack/slack-users.js';

const SLACK_LINK_CSRF_COOKIE = 'slack_link_csrf';
const SLACK_LINK_CSRF_MAX_AGE_MS = 10 * 60 * 1000;

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function csrfCookieBaseOptions() {
  return {
    httpOnly: true,
    signed: true,
    sameSite: 'lax',
    secure: PUBLIC_HOST.startsWith('https://'),
  };
}

function verifyCsrfNonce(expectedNonce, providedNonce) {
  if (typeof expectedNonce !== 'string' || typeof providedNonce !== 'string') {
    return false;
  }
  if (!expectedNonce || !providedNonce) return false;
  const expectedBuf = Buffer.from(expectedNonce, 'utf8');
  const providedBuf = Buffer.from(providedNonce, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function page(title, body) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;line-height:1.5">
<h2>${escapeHtml(title)}</h2>${body}</body>`;
}

/**
 * Slack account-link browser routes. Kept as Express routes (not Feathers services) because
 * Slack users open the link in a browser and submit a plain HTML form.
 */
export default function createSlackRoutes(app) {
  const router = Router();
  const findSlackApp = (id) =>
    app
      .service('admin/slack')
      .get(id)
      .catch(() => null);

  /** Cookie user for browser flows; returns null when signed out so we can explain instead of 401. */
  async function currentUser(req) {
    if (req.user) {
      return isApprovedUser(req.user) ? req.user : null;
    }
    if (req.pendingUser) {
      return null;
    }
    const userId = req.signedCookies?.userId;
    if (!userId) return null;
    try {
      const user = await app.service('users').get(userId, {});
      return user && isApprovedUser(user) ? user : null;
    } catch {
      return null;
    }
  }

  const signInPage = (res) =>
    res
      .status(401)
      .send(
        page(
          'Log in to Baguette',
          `<p>Log in to Baguette, then open this link again.</p><p><a href="${escapeHtml(PUBLIC_HOST)}">Open Baguette</a></p>`
        )
      );

  /** The Slack app and user a link token is for; null if the token is bad or the app is gone. */
  async function readLinkToken(token) {
    const link = readSlackToken(token);
    if (!link?.slack_app_id || !link?.slack_user_id) return null;
    const slackApp = await findSlackApp(link.slack_app_id);
    return slackApp ? { slackApp, slackUserId: link.slack_user_id } : null;
  }

  const expiredLinkPage = (res) =>
    res
      .status(400)
      .send(page('Link expired', '<p>Tag the bot in Slack again to get a fresh link.</p>'));

  // Linking needs a click: a link someone forwards must not connect *their* Slack identity to
  // whoever happens to open it, so the page says whose Slack account this is and asks.
  router.get('/api/slack/link', async (req, res) => {
    const user = await currentUser(req);
    if (!user) return signInPage(res);
    const link = await readLinkToken(req.query.token);
    if (!link) return expiredLinkPage(res);

    const csrfNonce = crypto.randomBytes(32).toString('hex');
    res.cookie(SLACK_LINK_CSRF_COOKIE, csrfNonce, {
      ...csrfCookieBaseOptions(),
      maxAge: SLACK_LINK_CSRF_MAX_AGE_MS,
    });

    const name = await slackUserName(link.slackApp.bot_token, link.slackUserId);
    const who = name ? `${name} (${link.slackUserId})` : link.slackUserId;
    res.send(
      page(
        'Connect your Slack account?',
        `<p>Connect the Slack user <strong>${escapeHtml(who)}</strong> to your Baguette account ` +
          `<strong>${escapeHtml(user.username)}</strong>?</p>` +
          '<p>From then on, when that Slack user tags the bot, sessions run as you — with your ' +
          'repositories and GitHub access. Only continue if that Slack account is yours.</p>' +
          '<form method="post" action="/api/slack/link">' +
          `<input type="hidden" name="token" value="${escapeHtml(req.query.token)}">` +
          `<input type="hidden" name="csrf" value="${escapeHtml(csrfNonce)}">` +
          '<button type="submit" style="font-size:1rem;padding:.5rem 1rem">Connect</button></form>'
      )
    );
  });

  router.post('/api/slack/link', express.urlencoded({ extended: true }), async (req, res) => {
    const user = await currentUser(req);
    if (!user) return signInPage(res);

    const expectedCsrf = req.signedCookies?.[SLACK_LINK_CSRF_COOKIE];
    const providedCsrf = req.body?.csrf;
    res.clearCookie(SLACK_LINK_CSRF_COOKIE, csrfCookieBaseOptions());
    if (!verifyCsrfNonce(expectedCsrf, providedCsrf)) {
      return res
        .status(403)
        .send(
          page(
            'Forbidden',
            '<p>Invalid or expired form submission. Please reopen the link from Slack.</p>'
          )
        );
    }

    const link = await readLinkToken(req.body?.token);
    if (!link) return expiredLinkPage(res);

    await app.service('admin/slack').linkUser({
      slack_app_id: link.slackApp.id,
      slack_user_id: link.slackUserId,
      user_id: user.id,
    });
    res.send(
      page(
        'Slack connected',
        '<p>Your Slack account is linked to Baguette. Head back to Slack and tag the bot to start working.</p>'
      )
    );
  });

  return router;
}
