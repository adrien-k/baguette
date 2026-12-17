/**
 * Inbound Slack bot: hands what people say in Slack to their Slack global session and posts its
 * answers back to the thread.
 *
 * A Slack global session is a global session (one per Slack thread, or one per 1:1 DM, owned by the
 * Baguette user whose message started it) that stays free to answer because it hands real work to
 * other sessions. The bot only listens to its owner — a Baguette user who linked their Slack
 * account — and to the people the owner allowed. Everyone else is ignored. Direct messages do not
 * need an @mention.
 */
import { isApprovedUser } from '../../../shared/user-status.js';
import { slackMessageMeta } from '../../../shared/slack-user-message.js';
import logger from '../../logger.js';
import { getPrimaryBuilderAgent } from '../agents-db.js';
import {
  buildUserTurnMessageJson,
  sessionMessageIdentity,
} from '../feathers/message-create-fields.js';
import { deleteMessage, setAgentSessionStatus } from './slack.js';
import {
  QUEUED_NOTE,
  STEERED_NOTE,
  UNTAGGED_NOTE,
  allowedPersonNote,
} from './slack-agent-notes.js';
import { createSlackContext } from './slack-context.js';
import { nudgeToLogIn, say, sayPrivately, updateOrSay } from './slack-replies.js';
import { resolveSlackText } from './slack-mentions.js';
import { createSlackStatus } from './slack-status.js';
import { isSlackDirectMessage, stripBotMention } from './slack-text.js';
import { slackUserLabel, slackUserName } from './slack-users.js';
import { handleSlackInteractive } from './slack-interactive.js';
import {
  bindSlackThread,
  ensureSlackThreadSession,
  findLiveChannelSessions,
  findLiveThreadSessions,
  isSlackUserAllowed,
  slackIdOf,
} from './slack-sessions.js';

const EVENT_DEDUP_TTL_MS = 1000 * 60 * 10;
/** How long after a Slack message its thread stays the session's reply target for tools. */
const REPLY_TARGET_TTL_MS = 1000 * 60 * 30;

const DELIVERY_NOTES = { steer: STEERED_NOTE, queue: QUEUED_NOTE, normal: '' };

export function createSlackBot(app) {
  const db = () => app.get('db');
  const { slackContext, filesOfEvent } = createSlackContext();
  const status = createSlackStatus();
  const seenEvents = new Map();
  /** sessionId → the thread of the message the global session is answering right now. */
  const replyTargets = new Map();

  function pruneSeen(now = Date.now()) {
    for (const [id, at] of seenEvents) {
      if (now - at > EVENT_DEDUP_TTL_MS) seenEvents.delete(id);
    }
    return now;
  }

  /** Slack redelivers events it thinks were not acknowledged; handle each event id once. */
  function isDuplicateEvent(eventId) {
    const now = pruneSeen();
    if (!eventId) return false;
    if (seenEvents.has(eventId)) return true;
    seenEvents.set(eventId, now);
    return false;
  }

  /**
   * A DM can arrive as both `message.im` and `app_mention`. Same channel+ts is one user message.
   * Only call this for events we are about to handle, so edits and chatter don't consume the key.
   */
  function isDuplicateMessage(channel, ts) {
    if (!channel || !ts) return false;
    const now = pruneSeen();
    const key = `msg:${channel}:${ts}`;
    if (seenEvents.has(key)) return true;
    seenEvents.set(key, now);
    return false;
  }

  const findLink = (slackApp, slackUserId) =>
    db()('slack_user_links')
      .where({ integration_id: slackApp.id, slack_user_id: slackUserId })
      .first();

  /** The approved Baguette user, or null (no id, unknown user, or not approved yet). */
  async function approvedUser(userId) {
    if (userId == null) return null;
    try {
      const user = await app.service('users').get(userId, {});
      return user && isApprovedUser(user) ? user : null;
    } catch {
      return null;
    }
  }

  // ── Who a message is for ────────────────────────────────────────────────────────────────

  /**
   * Sessions this message can join. Exact thread first; unthreaded 1:1 DMs reuse the live session
   * already serving that IM (Slack's DM UI is a flat transcript).
   */
  async function servingSessions(slackApp, event, threadTs) {
    const exact = await findLiveThreadSessions(db(), slackApp.id, event.channel, threadTs);
    if (exact.length) return exact;
    if (isSlackDirectMessage(event) && !event.thread_ts) {
      return findLiveChannelSessions(db(), slackApp.id, event.channel);
    }
    return [];
  }

  /**
   * The global sessions a message goes to. The global session serving the thread when the sender owns
   * it or its owner allowed them. A thread nobody serves yet gets a new global session, owned by the
   * sender, when they are a linked Baguette user and tagged the bot (`session: null`). Nobody else
   * gets a route.
   */
  async function routesFor({ slackApp, event, threadTs }) {
    const link = await findLink(slackApp, event.user);
    const sender = await approvedUser(link?.user_id);
    const serving = await servingSessions(slackApp, event, threadTs);
    const routes = [];

    if (sender) {
      const own = serving.find((session) => session.user_id === sender.id) ?? null;
      if (own || !serving.length) {
        routes.push({ owner: sender, session: own, role: 'owner' });
      }
    }
    for (const session of serving) {
      if (session.user_id === sender?.id) continue;
      if (!(await isSlackUserAllowed(db(), session.id, event.user))) continue;
      const owner = await approvedUser(session.user_id);
      if (owner) routes.push({ owner, session, role: 'allowed' });
    }
    return { routes, sender, serving };
  }

  // ── Delivering messages ─────────────────────────────────────────────────────────────────

  /** The message with mentions, channels and links written out, for the agent and the chat. */
  const readable = (slackApp, text) =>
    resolveSlackText(slackApp.bot_token, text, { botUserId: slackApp.bot_user_id });

  /** The owner as the global session should address them: "Jan (<@U1>)". */
  async function ownerLabel(slackApp, owner) {
    const slackId = await slackIdOf(db(), slackApp.id, owner.id);
    return slackId ? slackUserLabel(slackApp.bot_token, slackId) : 'the owner';
  }

  /**
   * What the global session receives for a Slack message (notes, the person's words and the Slack
   * context) and how the chat labels it.
   */
  async function composeMessage({
    slackApp,
    event,
    threadTs,
    text,
    untagged,
    owner,
    role,
    followUp,
  }) {
    const token = slackApp.bot_token;
    const [readableText, context, userName] = await Promise.all([
      readable(slackApp, text),
      slackContext(slackApp, event, threadTs, { userId: owner.id, followUp, untagged }),
      slackUserName(token, event.user),
    ]);
    const whoNote =
      role === 'allowed'
        ? allowedPersonNote(
            await slackUserLabel(token, event.user),
            await ownerLabel(slackApp, owner)
          )
        : '';
    return {
      body: `${whoNote}${untagged ? UNTAGGED_NOTE : ''}${readableText}${context}`,
      meta: slackMessageMeta({
        userId: event.user,
        userName,
        text: readableText,
        allowed: role === 'allowed',
        untagged,
      }),
    };
  }

  /**
   * How a message reaches the global session now: `steer` into the running turn, `queue` while its
   * workspace is set up or an approval is pending (a new turn would be rejected), or `normal` —
   * the global session is idle, so the message starts a turn.
   */
  async function deliveryMode(sessionId) {
    const [session, builder] = await Promise.all([
      db()('sessions').where({ id: sessionId }).first(),
      getPrimaryBuilderAgent(db(), sessionId),
    ]);
    if (builder?.status === 'running') return 'steer';
    if (session?.status === 'provisioning' || builder?.status === 'approval') return 'queue';
    return 'normal';
  }

  /**
   * Replies the session posts with SlackPostMessage go to the thread of the message it is
   * answering, so remember where that came from.
   */
  function armReply(sessionId, target) {
    replyTargets.set(sessionId, { ...target, armedAt: Date.now() });
  }

  /** The thread being answered, unless it has been too long since the message arrived. */
  function liveReplyTarget(sessionId) {
    const target = replyTargets.get(sessionId);
    if (target && Date.now() - target.armedAt > REPLY_TARGET_TTL_MS) {
      replyTargets.delete(sessionId);
      return null;
    }
    return target ?? null;
  }

  /** Turn ids are strings so a missing one ('none') can never equal a real one. */
  const turnKey = (turnId) => (turnId == null ? 'none' : String(turnId));

  /**
   * The thread the global session is answering, for tools that post without naming one. A target
   * that a SlackPostMessage answered in an earlier turn no longer counts — a later wake-up must
   * name its thread instead of landing in an old conversation — but the answering turn itself may
   * keep using it (progress, then the answer).
   */
  const replyTarget = (sessionId, turnId) => {
    const target = liveReplyTarget(sessionId);
    if (!target) return null;
    if (target.answeredTurnId != null && target.answeredTurnId !== turnKey(turnId)) {
      replyTargets.delete(sessionId);
      return null;
    }
    return { channel: target.channel, threadTs: target.threadTs };
  };

  /**
   * The thread's message was answered with a post that resolved through its reply target: the
   * target retires when that turn ends.
   */
  function markReplyTargetAnswered(sessionId, turnId) {
    const target = replyTargets.get(sessionId);
    if (target && target.answeredTurnId == null) target.answeredTurnId = turnKey(turnId);
  }

  /** Hands a message to an existing global session. */
  async function sendToGlobalSession({
    slackApp,
    event,
    threadTs,
    text,
    untagged,
    owner,
    session,
    role,
  }) {
    const target = { channel: event.channel, threadTs };
    const followUp = (
      await findLiveThreadSessions(db(), slackApp.id, event.channel, threadTs)
    ).some((serving) => serving.id === session.id);
    const statusShown = status.show(session.id, slackApp, target).catch(() => {});
    const failed = async (message) => {
      replyTargets.delete(session.id);
      await statusShown;
      await status.clear(session.id);
      await say(slackApp, event.channel, threadTs, message);
    };

    const builder = await getPrimaryBuilderAgent(db(), session.id);
    if (!builder) {
      await failed("Your Slack global session isn't available.");
      return;
    }
    try {
      const { body, meta } = await composeMessage({
        slackApp,
        event,
        threadTs,
        text,
        untagged,
        owner,
        role,
        followUp,
      });
      // Re-read the mode last: the turn may have started or ended while the context was built.
      const mode = await deliveryMode(session.id);
      const message_json = buildUserTurnMessageJson(`${DELIVERY_NOTES[mode]}${body}`, meta);
      const identity = sessionMessageIdentity(builder);
      if (mode === 'queue') {
        await app
          .service('queued-messages')
          .create(
            { session_id: session.id, message_json, kind: 'turn', ...identity },
            { user: owner }
          );
      } else {
        await armReply(session.id, target);
        await app.service('messages').create(
          {
            session_id: session.id,
            type: 'user',
            message_json,
            ...identity,
            ...(mode === 'steer' ? { force: true } : {}),
          },
          { user: owner }
        );
      }
      await statusShown;
    } catch (err) {
      logger.warn(
        { err: err.message, sessionId: session.id },
        'slack: delivering a message failed'
      );
      await failed(`Couldn't pass that on to your Slack global session: ${err.message}`);
    }
  }

  /** A thread's first message: creates its global session (owned by the sender), with the message as its first prompt. */
  async function startGlobalSession({ slackApp, event, threadTs, text, untagged, owner }) {
    const reply = (message) => say(slackApp, event.channel, threadTs, message);
    if (!text.trim() && !(await filesOfEvent(slackApp, event, threadTs)).length) {
      await reply(
        "I'm here. Tell me what you need — I can start sessions, check on them and more."
      );
      return;
    }
    const placeholderTs = await reply('Setting up your Slack global session… 🥖');
    const target = { channel: event.channel, threadTs };
    try {
      const { body, meta } = await composeMessage({
        slackApp,
        event,
        threadTs,
        text,
        untagged,
        owner,
        role: 'owner',
        followUp: false,
      });
      const { session, created } = await ensureSlackThreadSession(app, {
        slackApp,
        user: owner,
        channelId: event.channel,
        threadTs,
        prompt: body,
        messageMeta: meta,
        reuseChannel: isSlackDirectMessage(event) && !event.thread_ts,
      });
      if (!created && session.user_id !== owner.id) {
        // Someone else's message started this thread's session while this one was being prepared.
        await updateOrSay(
          slackApp,
          event.channel,
          threadTs,
          placeholderTs,
          'This thread already has a Slack global session of someone else.'
        );
        return;
      }
      if (placeholderTs) {
        await deleteMessage(slackApp.bot_token, {
          channel: event.channel,
          ts: placeholderTs,
        }).catch(() => {});
      }
      if (!created) {
        await sendToGlobalSession({
          slackApp,
          event,
          threadTs,
          text,
          untagged,
          owner,
          session,
          role: 'owner',
        });
        return;
      }
      armReply(session.id, target);
      await status.show(session.id, slackApp, target).catch(() => {});
    } catch (err) {
      logger.warn({ err: err.message }, 'slack: starting the global session failed');
      await updateOrSay(
        slackApp,
        event.channel,
        threadTs,
        placeholderTs,
        `Couldn't start your Slack global session: ${err.message}`
      );
    }
  }

  // ── Events ──────────────────────────────────────────────────────────────────────────────

  /** A message addressed to the bot (`app_mention` in a channel, or any message in a 1:1 DM). */
  async function handleMessage({ slackApp, event, text }) {
    const threadTs = event.thread_ts ?? event.ts;
    const { routes, sender, serving } = await routesFor({ slackApp, event, threadTs });
    if (!routes.length) {
      // Strangers are ignored; someone who is not a Baguette user yet gets one private pointer,
      // unless they tagged the bot in a conversation that already belongs to someone's global session.
      if (!sender && !serving.length) await nudgeToLogIn(slackApp, event);
      return;
    }
    for (const route of routes) {
      const message = { slackApp, event, threadTs, text, untagged: false, ...route };
      if (route.session) {
        if (isSlackDirectMessage(event)) {
          await bindSlackThread(app, slackApp.id, event.channel, threadTs, route.session.id);
        }
        await sendToGlobalSession(message);
      } else {
        await startGlobalSession(message);
      }
    }
  }

  /**
   * The Stop button Slack shows under a working agent (it appears once the app subscribes to
   * `agent_session_stopped`): the owner interrupts their global session. Slack leaves the status as it
   * was, so it is put back to `active` here.
   */
  async function handleAgentSessionStopped({ slackApp, event }) {
    const threadTs = event.thread_ts;
    if (!threadTs) return;
    const serving = await findLiveThreadSessions(db(), slackApp.id, event.channel, threadTs);
    if (!serving.length) return;
    const link = await findLink(slackApp, event.user);
    const owned = serving.filter((session) => session.user_id === link?.user_id);
    if (!owned.length) {
      await sayPrivately(slackApp, {
        channel: event.channel,
        user: event.user,
        threadTs,
        text: 'Only its owner can stop it.',
      });
      return;
    }
    for (const session of owned) {
      const owner = await approvedUser(session.user_id);
      if (owner) {
        await app
          .service('sessions')
          .stop(session.id, { user: owner })
          .catch((err) => logger.warn({ err: err.message }, 'slack: stop failed'));
      }
      replyTargets.delete(session.id);
      await status.clear(session.id);
    }
    await setAgentSessionStatus(slackApp.bot_token, {
      channel: event.channel,
      threadTs,
      status: 'active',
    }).catch((err) => logger.debug({ err: err.message }, 'slack: failed to reset agent status'));
  }

  /** Entry point for a verified `event_callback` payload. */
  async function handleEventCallback(slackApp, payload) {
    if (isDuplicateEvent(payload.event_id)) return;
    const event = payload.event;
    logger.debug(
      { app: slackApp.name, type: event?.type, user: event?.user, channel: event?.channel },
      'slack: event received'
    );
    if (!event?.user || event.bot_id || event.user === slackApp.bot_user_id) return;
    // Edits, joins, deletions… — but a message with files is a `file_share`.
    if (event.subtype && !['thread_broadcast', 'file_share'].includes(event.subtype)) return;

    if (event.type === 'agent_session_stopped') {
      await handleAgentSessionStopped({ slackApp, event });
      return;
    }

    const dm = isSlackDirectMessage(event);
    if (event.type !== 'app_mention' && !(event.type === 'message' && dm)) return;
    if (isDuplicateMessage(event.channel, event.ts)) return;

    await handleMessage({
      slackApp,
      event,
      text: stripBotMention(event.text, slackApp.bot_user_id),
    });
  }

  // ── Results ──────────────────────────────────────────────────────────────────────────────

  /** Subscribes to session activity; call once after the services exist. */
  function start() {
    app.service('sessions').on('turn:complete', async (data) => {
      try {
        await status.clear(data.session_id);
      } catch (err) {
        logger.warn({ err: err.message }, 'slack: clearing the working status failed');
      }
    });
  }

  async function handleInteractive(slackApp, payload) {
    return handleSlackInteractive(app, slackApp, payload);
  }

  return {
    handleEventCallback,
    handleInteractive,
    markReplyTargetAnswered,
    replyTarget,
    start,
  };
}
