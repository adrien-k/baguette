import {
  getChannelInfo,
  getPermalink as slackGetPermalink,
  isChannelMember,
  postMessage as slackPostMessage,
  resolveChannelId as slackResolveChannelId,
} from '../../slack/slack.js';
import { loadSessionSlackFooterUsageSummary } from '../../pr-footer-usage.js';
import { servesSlackChannel } from '../../slack/slack-sessions.js';
import { getPrimaryBuilderAgent } from '../../agents-db.js';
import { PUBLIC_HOST } from '../../../config.js';
import { fail } from './result.js';

/** Slack apps with a usable bot token, via the admin CRUD service (internal = decrypted). */
export async function loadConfiguredSlackApps(app) {
  try {
    const service = app.service?.('admin/slack');
    if (!service?.find) return [];
    const result = await service.find({ paginate: false });
    const rows = Array.isArray(result) ? result : (result?.data ?? []);
    return rows.filter((row) => row.bot_token);
  } catch {
    return [];
  }
}

function formatSlackAppList(apps) {
  return apps.map((a) => `"${a.name}"`).join(', ');
}

/** Slack failures are expected (bad channel, missing scope) — report them, don't crash the turn. */
export function slackHandler(handler) {
  return async (args) => {
    try {
      return await handler(args);
    } catch (err) {
      return fail(err.message);
    }
  };
}

export function createSlackHelpers(ctx) {
  const { app, getSession, describeAgent, slackApps: initialSlackApps } = ctx;
  const db = app.get('db');

  const sessionUrl = (s) => `${PUBLIC_HOST}/sessions/${s.id}`;

  const slackAppNames = initialSlackApps.map((a) => a.name);
  let slackAppHint = 'Configured in Settings → Integrations.';
  if (slackAppNames.length > 1) {
    slackAppHint = `One of: ${formatSlackAppList(initialSlackApps)}.`;
  } else if (slackAppNames.length === 1) {
    slackAppHint = `Defaults to "${slackAppNames[0]}".`;
  }

  /** Picks a Slack app by name, or the only configured one. Reloads in case apps changed mid-session. */
  const resolveSlackApp = async (appName) => {
    const apps = await loadConfiguredSlackApps(app);
    if (!apps.length) {
      throw new Error('Slack is not configured. Add a Slack app in Settings → Integrations.');
    }
    if (appName) {
      const found = apps.find((a) => a.name === appName);
      if (!found) {
        throw new Error(`Unknown Slack app "${appName}". Available: ${formatSlackAppList(apps)}.`);
      }
      return found;
    }
    if (apps.length === 1) return apps[0];
    throw new Error(
      `Multiple Slack apps configured (${formatSlackAppList(apps)}). Pass \`app\` to choose one.`
    );
  };

  /** Slack messages carry their origin so a human can jump from the thread to the session. */
  const withSlackFooter = async (text, s) => {
    const usageSummary = await loadSessionSlackFooterUsageSummary(db, s);
    const details = usageSummary ?? describeAgent(s);
    return `${text}\n\n_via <${sessionUrl(s)}|baguette#${s.id}> · ${details}_`;
  };

  /** The Slack user id the session's owner has linked for this app, or null. */
  const ownerSlackId = async (slackApp, sessionId) => {
    const db = app.get('db');
    const session = await db('sessions').where({ id: sessionId }).first();
    if (!session) return null;
    const link = await db('slack_user_links')
      .where({ integration_id: slackApp.id, user_id: session.user_id })
      .first();
    return link?.slack_user_id ?? null;
  };

  /**
   * Whether this session may read a Slack channel. The bot token sees every channel the bot is
   * in, so reads are limited to what the session's owner could read themselves: the channel
   * a channel the global session already serves, public channels, and private channels / DMs the owner
   * (by their linked Slack account) is a member of. Anything unverifiable is refused.
   */
  const mayReadChannel = async (slackApp, channelId) => {
    try {
      const session = await getSession();
      if (!session?.id) return false;
      if (await servesSlackChannel(app.get('db'), session.id, channelId)) return true;
      const info = await getChannelInfo(slackApp.bot_token, channelId);
      if (!info.isPrivate && !info.isDirect) return true;
      const slackUser = await ownerSlackId(slackApp, session.id);
      if (!slackUser) return false;
      return await isChannelMember(slackApp.bot_token, channelId, slackUser);
    } catch {
      return false;
    }
  };

  const channelRefusal = (channelId) =>
    `I can't read ${channelId}: it is private and the session owner is not verifiably a member ` +
    "(or the global session doesn't serve it). Ask them to paste what they mean here instead.";

  const assertMayReadChannel = async (slackApp, channelId) => {
    if (!(await mayReadChannel(slackApp, channelId))) throw new Error(channelRefusal(channelId));
  };

  /** A file is readable where its channel is, or by the person who uploaded it. */
  const assertMayReadFile = async (slackApp, file) => {
    for (const channelId of file.channel_ids ?? []) {
      if (await mayReadChannel(slackApp, channelId)) return;
    }
    const session = await getSession();
    const slackUser = session?.id ? await ownerSlackId(slackApp, session.id) : null;
    if (slackUser && file.user_id === slackUser) return;
    throw new Error(
      "I can't download that file: it was not shared somewhere the session owner can read."
    );
  };

  /** The Slack app to use: the named one, else the global session's own app, else the only one. */
  const slackAppFor = async (appName) => {
    const session = await getSession();
    if (!appName && session?.integration_id) {
      const apps = await loadConfiguredSlackApps(app);
      const own = apps.find((a) => a.id === session.integration_id);
      if (own) return own;
    }
    return resolveSlackApp(appName);
  };

  /** The turn currently running in a session (its id, or null) — what a reply target belongs to. */
  const builderTurnId = async (sessionId) => {
    if (!sessionId) return null;
    const builder = await getPrimaryBuilderAgent(db, sessionId);
    return builder?.active_turn_id ?? null;
  };

  /**
   * Where a Slack call lands: the given channel, else the Slack message the global session is
   * answering right now (its channel and thread). Throws when neither is known. `fromReplyTarget`
   * says the thread came from that message rather than an explicit channel.
   */
  const resolveTarget = async ({ channel, appName }) => {
    const session = await getSession();
    const reply = channel
      ? null
      : (app.get('slackBot')?.replyTarget(session?.id, await builderTurnId(session?.id)) ?? null);
    if (!channel && !reply) {
      throw new Error(
        'channel is required: no Slack message is being answered right now. Pass the channel id (and thread_ts) from the message you are replying to.'
      );
    }
    const slackApp = await slackAppFor(appName);
    const channelId = reply
      ? reply.channel
      : await slackResolveChannelId(slackApp.bot_token, channel);
    return { slackApp, channelId, threadTs: reply?.threadTs, fromReplyTarget: Boolean(reply) };
  };

  /** The thread of the message the session is answering, for tools that only read it. */
  const replyThread = async (session) =>
    app.get('slackBot')?.replyTarget(session?.id, await builderTurnId(session?.id)) ?? null;

  /** The reply target's message was answered: the target retires when this turn ends. */
  const markReplyTargetAnswered = async (sessionId) => {
    app.get('slackBot')?.markReplyTargetAnswered?.(sessionId, await builderTurnId(sessionId));
  };

  return {
    assertMayReadChannel,
    assertMayReadFile,
    sessionUrl,
    slackAppHint,
    resolveSlackApp,
    loadSlackApps: () => loadConfiguredSlackApps(app),
    slackAppFor,
    resolveTarget,
    replyThread,
    markReplyTargetAnswered,
    withSlackFooter,
    slackPostMessage,
    slackGetPermalink,
    slackResolveChannelId,
    getSession,
  };
}
