import { createAccountContext } from '../mcp/lib/account-context.js';
import { createCreateSessionTool } from '../mcp/tools/create-session.js';
import { replaceSessionAllowedUsers } from '../feathers/slack.service.js';
import { createGlobalSessionModelResolver } from './slack-global-session-model.js';

/** `db -> Map<'integrationId:channel:thread', Promise>` so concurrent first messages don't create two sessions. */
const startingByDb = new WeakMap();

function startingMapFor(db) {
  let map = startingByDb.get(db);
  if (!map) {
    map = new Map();
    startingByDb.set(db, map);
  }
  return map;
}

/** Live (not archived) global sessions serving a Slack thread. */
export async function findLiveThreadSessions(db, integrationId, channelId, threadTs) {
  return db('sessions')
    .join('integration_threads as t', 't.session_id', 'sessions.id')
    .where({
      'sessions.integration_id': integrationId,
      't.integration_id': integrationId,
      't.external_chat_id': channelId,
      't.external_thread_id': threadTs,
    })
    .whereNull('sessions.archived_at')
    .select('sessions.*');
}

/** Live global sessions serving any thread in a Slack channel (one row per session). */
export async function findLiveChannelSessions(db, integrationId, channelId) {
  const rows = await db('sessions')
    .join('integration_threads as t', 't.session_id', 'sessions.id')
    .where({
      'sessions.integration_id': integrationId,
      't.integration_id': integrationId,
      't.external_chat_id': channelId,
    })
    .whereNull('sessions.archived_at')
    .orderBy('sessions.updated_at', 'desc')
    .select('sessions.*');
  const seen = new Set();
  return rows.filter((session) => {
    if (seen.has(session.id)) return false;
    seen.add(session.id);
    return true;
  });
}

/** Whether a global session serves any thread in a Slack channel. */
export async function servesSlackChannel(db, sessionId, channelId) {
  const row = await db('integration_threads')
    .where({ session_id: sessionId, external_chat_id: channelId })
    .first();
  return Boolean(row);
}

/** Binds a Slack thread to a global session through the integrations service. */
export async function bindSlackThread(app, integrationId, channelId, threadTs, sessionId) {
  await app.service('integrations').setThreadSession(integrationId, channelId, threadTs, sessionId);
}

/** Creates a thread's global session through the same tool agents use, so model defaults apply. */
async function startSlackThreadSession(
  app,
  { slackApp, user, channelId, threadTs, prompt, messageMeta }
) {
  const db = app.get('db');
  const integrationContext = {
    type: 'slack',
    chat_id: channelId,
    message_thread_id: threadTs,
    channel_id: channelId,
    thread_ts: threadTs,
  };
  const tool = createCreateSessionTool({
    ...createAccountContext(user, app),
    integrationId: slackApp.id,
    integrationContext,
    resolveBuilderModel: createGlobalSessionModelResolver(app),
    initialMessageMeta: messageMeta,
  });
  const result = await tool.handler({ is_global: true, initial_prompt: prompt });
  const created = JSON.parse(result.content[0].text);
  if (!created.ok) throw new Error(created.error);
  const session = await db('sessions').where({ id: created.sessionId }).first();
  // Internal patch: omit provider so field allow-lists keep integration columns and `patched` fires.
  await app.service('sessions').patch(
    session.id,
    {
      integration_id: slackApp.id,
      integration_context_json: JSON.stringify({
        type: 'slack',
        chat_id: channelId,
        message_thread_id: threadTs,
        channel_id: channelId,
        thread_ts: threadTs,
      }),
    },
    { provider: undefined }
  );
  // Bound to its thread before anything else can look for it.
  await bindSlackThread(app, slackApp.id, channelId, threadTs, session.id);
  const refreshed = await db('sessions').where({ id: session.id }).first();
  return { session: refreshed, created: true };
}

/**
 * The global session of a Slack thread, created on first use and owned by `user`.
 * `prompt` is the first message when it has to be created; `created` tells the caller that
 * message is already delivered.
 */
export async function ensureSlackThreadSession(
  app,
  { slackApp, user, channelId, threadTs, prompt, messageMeta, reuseChannel = false }
) {
  const db = app.get('db');
  const [existing] = await findLiveThreadSessions(db, slackApp.id, channelId, threadTs);
  if (existing) return { session: existing, created: false };
  if (reuseChannel) {
    const [channelExisting] = await findLiveChannelSessions(db, slackApp.id, channelId);
    if (channelExisting) {
      await bindSlackThread(app, slackApp.id, channelId, threadTs, channelExisting.id);
      return { session: channelExisting, created: false };
    }
  }

  const starting = startingMapFor(db);
  const key = reuseChannel
    ? `${slackApp.id}:${channelId}`
    : `${slackApp.id}:${channelId}:${threadTs}`;
  if (!starting.has(key)) {
    const start = startSlackThreadSession(app, {
      slackApp,
      user,
      channelId,
      threadTs,
      prompt,
      messageMeta,
    });
    starting.set(key, start);
    start.finally(() => starting.delete(key)).catch(() => {});
  }
  const result = await starting.get(key);
  if (!reuseChannel) return result;
  const [exact] = await findLiveThreadSessions(db, slackApp.id, channelId, threadTs);
  if (exact) return { session: result.session, created: result.created };
  await bindSlackThread(app, slackApp.id, channelId, threadTs, result.session.id);
  return { session: result.session, created: false };
}

/** Slack user ids the owner allowed to talk to the global session. */
export async function allowedSlackIds(db, sessionId) {
  const rows = await db('slack_session_allowed_users')
    .where({ session_id: sessionId })
    .orderBy('created_at', 'asc')
    .select('slack_user_id');
  return rows.map((row) => row.slack_user_id);
}

export async function isSlackUserAllowed(db, sessionId, slackUserId) {
  const row = await db('slack_session_allowed_users')
    .where({ session_id: sessionId, slack_user_id: slackUserId })
    .first();
  return Boolean(row);
}

function slackAppsService(dbOrApp) {
  if (typeof dbOrApp?.service !== 'function') return null;
  if (!dbOrApp.services?.['admin/slack']) return null;
  const slack = dbOrApp.service('admin/slack');
  if (typeof slack?.replaceSessionAllowedUsers !== 'function') return null;
  return slack;
}

/** Replaces the allow-list. Pass a Feathers app to go through `admin/slack`, or a knex instance. */
export async function setAllowedSlackIds(dbOrApp, sessionId, slackUserIds) {
  const slack = slackAppsService(dbOrApp);
  if (slack) return slack.replaceSessionAllowedUsers(sessionId, slackUserIds);
  return replaceSessionAllowedUsers(dbOrApp, sessionId, slackUserIds);
}

/** The Slack user id a Baguette user linked in an app, or null. */
export async function slackIdOf(db, integrationId, userId) {
  const link = await db('slack_user_links')
    .where({ integration_id: integrationId, user_id: userId })
    .first();
  return link?.slack_user_id ?? null;
}
