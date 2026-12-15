import { createAccountContext } from '../mcp/lib/account-context.js';
import { createCreateSessionTool } from '../mcp/tools/create-session.js';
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

/** Whether a global session serves any thread in a Slack channel. */
export async function servesSlackChannel(db, sessionId, channelId) {
  const row = await db('integration_threads')
    .where({ session_id: sessionId, external_chat_id: channelId })
    .first();
  return Boolean(row);
}

/**
 * Binds a Slack thread to a global session via `integrations.setThreadSession` when available,
 * falling back to direct `integration_threads` upsert when `integrations` is not registered.
 */
async function bindThreadSession(app, integrationId, channelId, threadTs, sessionId) {
  const integrations = app.services?.integrations ? app.service('integrations') : null;
  if (integrations?.setThreadSession) {
    await integrations.setThreadSession(integrationId, channelId, threadTs, sessionId);
    return;
  }
  const now = new Date().toISOString();
  await app
    .get('db')('integration_threads')
    .insert({
      integration_id: integrationId,
      session_id: sessionId,
      external_chat_id: channelId,
      external_thread_id: threadTs,
      created_at: now,
      updated_at: now,
    })
    .onConflict(['integration_id', 'external_chat_id', 'external_thread_id'])
    .merge({
      session_id: sessionId,
      updated_at: now,
    });
}

/** Creates a thread's global session through the same tool agents use, so model defaults apply. */
async function startSlackThreadSession(
  app,
  { slackApp, user, channelId, threadTs, prompt, messageMeta }
) {
  const db = app.get('db');
  const tool = createCreateSessionTool({
    ...createAccountContext(user, app),
    integrationId: slackApp.id,
    resolveBuilderModel: createGlobalSessionModelResolver(app),
    initialMessageMeta: messageMeta,
  });
  const result = await tool.handler({ is_global: true, initial_prompt: prompt });
  const created = JSON.parse(result.content[0].text);
  if (!created.ok) throw new Error(created.error);
  const session = await db('sessions').where({ id: created.sessionId }).first();
  await db('sessions')
    .where({ id: session.id })
    .update({
      integration_id: slackApp.id,
      integration_context_json: JSON.stringify({
        type: 'slack',
        chat_id: channelId,
        message_thread_id: threadTs,
        channel_id: channelId,
        thread_ts: threadTs,
      }),
    });
  // Bound to its thread before anything else can look for it.
  await bindThreadSession(app, slackApp.id, channelId, threadTs, session.id);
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
  { slackApp, user, channelId, threadTs, prompt, messageMeta }
) {
  const db = app.get('db');
  const [existing] = await findLiveThreadSessions(db, slackApp.id, channelId, threadTs);
  if (existing) return { session: existing, created: false };

  const starting = startingMapFor(db);
  const key = `${slackApp.id}:${channelId}:${threadTs}`;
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
  return starting.get(key);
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

/** Replaces the allow-list. */
export async function setAllowedSlackIds(db, sessionId, slackUserIds) {
  await db.transaction(async (trx) => {
    await trx('slack_session_allowed_users').where({ session_id: sessionId }).delete();
    const ids = [...new Set(slackUserIds)];
    if (ids.length) {
      await trx('slack_session_allowed_users').insert(
        ids.map((slack_user_id) => ({ session_id: sessionId, slack_user_id }))
      );
    }
  });
}

/** The Slack user id a Baguette user linked in an app, or null. */
export async function slackIdOf(db, integrationId, userId) {
  const link = await db('slack_user_links')
    .where({ integration_id: integrationId, user_id: userId })
    .first();
  return link?.slack_user_id ?? null;
}
