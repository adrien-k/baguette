/**
 * Inbound Telegram update router.
 *
 * Maps Telegram bot commands and chat/thread messages from a global admin-configured
 * Telegram bot to Baguette Global sessions owned by the Baguette user whose
 * `user_telegram_settings.telegram_username` matches the sender's Telegram handle.
 */
import logger from '../logger.js';
import { PUBLIC_HOST } from '../config.js';
import {
  answerCallbackQuery,
  closeForumTopic,
  createForumTopic,
  sendChatAction,
  sendMessage,
} from './telegram.js';
import { handleAskUserCallbackQuery } from './telegram-ask-user.js';
import { handleCreateSessionCallbackQuery } from './telegram-create-session-approval.js';
import { handleGitPushCallbackQuery } from './telegram-git-push-approval.js';
import { handleRequestMcpServerCallbackQuery } from './telegram-request-mcp-server-approval.js';
import { handleSessionActionCallbackQuery } from './telegram-session-action-approval.js';
import { parseIntegrationConfig } from './feathers/integrations.service.js';
import { resolveEffectiveAgentDefaults } from './agent-config-resolver.js';
import { resolveAccountDefaultModel } from '../../shared/agent-default-model.js';
import { isApprovedUser } from '../../shared/user-status.js';
import { getPrimaryBuilderAgent } from './agents-db.js';
import {
  inferTelegramOutboundSendMode,
  applyTelegramOutboundSendModeFromUserText,
} from './telegram-outbound-send-mode.js';

const COMMAND_PATTERN = /^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/;

function parseCommand(text) {
  const match = COMMAND_PATTERN.exec(text);
  if (!match) return null;
  return {
    command: match[1].toLowerCase(),
    args: (match[2] ?? '').trim(),
  };
}

function integrationSessionUrl(integrationId, sessionId) {
  const host = PUBLIC_HOST.replace(/\/+$/, '');
  return `${host}/integrations/${integrationId}/sessions/${sessionId}`;
}

function resolveIntegrationConfig(integration) {
  if (integration?.config && typeof integration.config === 'object') {
    return parseIntegrationConfig(integration.config);
  }
  return parseIntegrationConfig(integration?.config_json);
}

function isSessionActive(session, userId) {
  if (!session) return false;
  if (userId != null && Number(session.user_id) !== Number(userId)) return false;
  if (session.archived_at) return false;
  if (session.status === 'archived' || session.status === 'archiving') return false;
  return true;
}

async function findActiveThreadSession(
  app,
  integrationsService,
  integration,
  chatId,
  threadId,
  ownerUserId
) {
  const thread = await integrationsService.getThreadSession(integration.id, chatId, threadId);
  if (!thread?.session_id) return null;
  const db = app.get('db');
  const session = await db('sessions').where({ id: thread.session_id }).first();
  if (!isSessionActive(session, ownerUserId)) return null;
  return session;
}

async function resolveOwnerBuilderDefaults(db, userId) {
  const defaults = await resolveEffectiveAgentDefaults(db, userId);
  if (defaults?.agent_config_id) {
    const out = { agent_config_id: defaults.agent_config_id };
    if (defaults.agent_sdk) out.agent_sdk = defaults.agent_sdk;
    if (defaults.model) out.model = defaults.model;
    if (defaults.model_params != null) out.model_params = defaults.model_params;
    return out;
  }

  const firstConfig = await db('agent_configs')
    .where({ user_id: userId })
    .whereNull('deleted_at')
    .orderBy('id', 'asc')
    .first();
  if (!firstConfig) return {};

  const out = {
    agent_config_id: firstConfig.id,
    agent_sdk: firstConfig.sdk,
  };
  const { model, model_params } = resolveAccountDefaultModel(null, firstConfig.default_model);
  if (model) out.model = model;
  if (model_params != null) out.model_params = model_params;
  return out;
}

async function resolveConfigWithModelOverride(db, userId, configId, modelOverride) {
  if (configId == null) return null;
  const cfg = await db('agent_configs')
    .where({ id: configId, user_id: userId })
    .whereNull('deleted_at')
    .first();
  if (!cfg) return null;
  const out = {
    agent_config_id: cfg.id,
    agent_sdk: cfg.sdk,
  };
  if (modelOverride?.model) {
    out.model = modelOverride.model;
    if (modelOverride.model_params != null) {
      out.model_params = modelOverride.model_params;
    }
  } else {
    const { model, model_params } = resolveAccountDefaultModel(null, cfg.default_model);
    if (model) out.model = model;
    if (model_params != null) out.model_params = model_params;
  }
  return out;
}

async function resolveInboundSessionModel(db, userId, userSettings) {
  const userRow = await db('users')
    .where({ id: userId })
    .select('global_default_config_id', 'global_default_model')
    .first();
  if (userRow?.global_default_config_id != null) {
    let parsedGlobalModel = null;
    if (userRow.global_default_model) {
      try {
        parsedGlobalModel = JSON.parse(userRow.global_default_model);
      } catch {
        parsedGlobalModel = null;
      }
    }
    const resolved = await resolveConfigWithModelOverride(
      db,
      userId,
      userRow.global_default_config_id,
      parsedGlobalModel
    );
    if (resolved) return resolved;
  }

  const legacyResolved = await resolveConfigWithModelOverride(
    db,
    userId,
    userSettings?.inbound_agent_config_id,
    userSettings?.inbound_model
  );
  if (legacyResolved) return legacyResolved;

  return resolveOwnerBuilderDefaults(db, userId);
}

function deriveTopicName(args) {
  const cleaned = typeof args === 'string' ? args.replace(/\s+/g, ' ').trim() : '';
  if (!cleaned) return 'New session';
  if (cleaned.length <= 64) return cleaned;
  return `${cleaned.slice(0, 61).trimEnd()}...`;
}

function formatStartReply(integrationName) {
  const label = integrationName || 'Telegram';
  return [
    `Hi! I'm connected to Baguette via "${label}".`,
    'Send any message here to start a new Baguette session thread, and reply inside that thread to continue it.',
    '',
    'Commands:',
    '/status — show the active session status',
    '/stop — stop the active session',
    '/archive — archive the active session and close this thread',
    '/id — show this chat ID and Telegram handle',
  ].join('\n');
}

function formatIdReply(chatId, threadId, username) {
  const lines = [`Chat ID: ${chatId}`];
  if (threadId) {
    lines.push(`Thread ID: ${threadId}`);
  }
  if (username) {
    lines.push(`Handle: @${username}`);
  } else {
    lines.push(
      'Handle: (none set — set a Telegram username in Telegram settings to link Baguette)'
    );
  }
  return lines.join('\n');
}

async function resolveAuthorizedOwner(app, integration, from, chatId) {
  const rawSenderUsername = typeof from?.username === 'string' ? from.username.trim() : '';
  if (!rawSenderUsername) {
    logger.warn(
      { integrationId: integration.id, chatId },
      'Ignoring Telegram update because sender has no Telegram username'
    );
    return { owner: null, userSettings: null, rawSenderUsername: '', reason: 'missing_username' };
  }

  const userSettingsService = app.service('user-telegram-settings');
  const userSettings = await userSettingsService.findByTelegramUsername(rawSenderUsername);
  if (!userSettings) {
    logger.warn(
      { integrationId: integration.id, chatId, telegramUsername: rawSenderUsername },
      'Ignoring Telegram update from unlinked Telegram handle'
    );
    return { owner: null, userSettings: null, rawSenderUsername, reason: 'unauthorized_user' };
  }

  let owner = null;
  try {
    owner = await app.service('users').get(userSettings.user_id, {});
  } catch {
    owner = null;
  }
  if (!isApprovedUser(owner)) {
    logger.warn(
      { integrationId: integration.id, chatId, userId: userSettings.user_id },
      'Ignoring Telegram update for unapproved or missing Baguette user'
    );
    return { owner: null, userSettings: null, rawSenderUsername, reason: 'unauthorized_user' };
  }

  const senderId = from?.id != null ? String(from.id) : null;
  if (userSettings.telegram_user_id != null && senderId !== String(userSettings.telegram_user_id)) {
    logger.warn(
      {
        integrationId: integration.id,
        chatId,
        userId: userSettings.user_id,
        expectedTelegramUserId: String(userSettings.telegram_user_id),
        actualTelegramUserId: senderId,
      },
      'Ignoring Telegram update because sender ID does not match pinned Telegram user ID'
    );
    return { owner: null, userSettings: null, rawSenderUsername, reason: 'unauthorized_user' };
  }

  let effectiveUserSettings = userSettings;
  if (userSettings.telegram_user_id == null && senderId) {
    const pinned = await userSettingsService.pinTelegramUserId(userSettings.user_id, senderId);
    if (pinned) {
      effectiveUserSettings = pinned;
    } else {
      const fresh = await userSettingsService.getForUser(userSettings.user_id);
      if (fresh?.telegram_user_id != null && senderId !== String(fresh.telegram_user_id)) {
        logger.warn(
          {
            integrationId: integration.id,
            chatId,
            userId: userSettings.user_id,
            expectedTelegramUserId: String(fresh.telegram_user_id),
            actualTelegramUserId: senderId,
          },
          'Ignoring Telegram update because sender ID does not match concurrently pinned Telegram user ID'
        );
        return { owner: null, userSettings: null, rawSenderUsername, reason: 'unauthorized_user' };
      }
      if (fresh) effectiveUserSettings = fresh;
    }
  }

  return {
    owner,
    userSettings: effectiveUserSettings,
    userSettingsService,
    rawSenderUsername,
    reason: null,
  };
}

/**
 * Handles a single Telegram Bot API `Update` for the given global integration.
 *
 * @param {import('feathers').Application} app
 * @param {object} integration - Internal integration record with plaintext `token` and parsed `config`
 * @param {object} update - Raw Telegram `Update` object
 */
export async function handleTelegramUpdate(app, integration, update) {
  const config = resolveIntegrationConfig(integration);
  const baseUrl = config.api_base_url ?? undefined;

  if (update?.callback_query) {
    const callbackQuery = update.callback_query;
    const from = callbackQuery.from;
    if (!from || from.is_bot) {
      return { action: 'ignored', reason: 'not_user_message' };
    }
    const cbChatId =
      callbackQuery.message?.chat?.id != null ? String(callbackQuery.message.chat.id) : '';
    const auth = await resolveAuthorizedOwner(app, integration, from, cbChatId);
    if (!auth.owner) {
      await answerCallbackQuery(integration.token, {
        callbackQueryId: callbackQuery.id,
        text: 'You are not authorized to use this bot.',
        showAlert: true,
        baseUrl,
      }).catch(() => {});
      return { action: 'ignored', reason: auth.reason };
    }
    const askResult = await handleAskUserCallbackQuery(
      app,
      integration,
      callbackQuery,
      auth.owner,
      baseUrl
    );
    if (askResult) return askResult;
    const createSessionResult = await handleCreateSessionCallbackQuery(
      app,
      integration,
      callbackQuery,
      auth.owner,
      baseUrl
    );
    if (createSessionResult) return createSessionResult;
    const requestMcpResult = await handleRequestMcpServerCallbackQuery(
      app,
      integration,
      callbackQuery,
      auth.owner,
      baseUrl
    );
    if (requestMcpResult) return requestMcpResult;
    const gitPushResult = await handleGitPushCallbackQuery(
      app,
      integration,
      callbackQuery,
      auth.owner,
      baseUrl
    );
    if (gitPushResult) return gitPushResult;
    const sessionActionResult = await handleSessionActionCallbackQuery(
      app,
      integration,
      callbackQuery,
      auth.owner,
      baseUrl
    );
    if (sessionActionResult) return sessionActionResult;
    await answerCallbackQuery(integration.token, {
      callbackQueryId: callbackQuery.id,
      baseUrl,
    }).catch(() => {});
    return { action: 'ignored', reason: 'unknown_callback' };
  }

  const message = update?.message;
  if (!message || message.from?.is_bot) {
    return { action: 'ignored', reason: 'not_user_message' };
  }

  const rawText = message.text ?? message.caption ?? '';
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  if (!text) {
    return { action: 'ignored', reason: 'empty_text' };
  }

  const chatId = message.chat?.id != null ? String(message.chat.id) : '';
  if (!chatId) {
    return { action: 'ignored', reason: 'missing_chat_id' };
  }

  let threadId = message.message_thread_id != null ? String(message.message_thread_id) : '';
  let messageThreadId = message.message_thread_id ?? undefined;

  const reply = (replyText, overrideThreadId = messageThreadId) =>
    sendMessage(integration.token, {
      chatId,
      text: replyText,
      messageThreadId: overrideThreadId,
      baseUrl,
    });

  const parsedCommand = parseCommand(text);
  const rawSenderUsername =
    typeof message.from?.username === 'string' ? message.from.username.trim() : '';

  if (parsedCommand?.command === 'id') {
    await reply(formatIdReply(chatId, threadId, rawSenderUsername || null));
    return { action: 'command', command: 'id' };
  }

  const auth = await resolveAuthorizedOwner(app, integration, message.from, chatId);
  if (!auth.owner) {
    return { action: 'ignored', reason: auth.reason };
  }
  const { owner, userSettings, userSettingsService } = auth;

  // Auto-capture default_chat_id on private DMs so outbound TelegramSendMessage works out of the box
  if (message.chat?.type === 'private') {
    const perAppService = app.services?.['user-integration-settings'];
    if (perAppService?.setDefaultChatIdIfEmpty) {
      await perAppService.setDefaultChatIdIfEmpty(owner.id, integration.id, chatId).catch(() => {});
    }
    if (!userSettings.default_chat_id) {
      await userSettingsService.setDefaultChatIdIfEmpty(owner.id, chatId).catch(() => {});
    }
  }

  const integrationsService = app.service('integrations');
  let messageText = text;
  let forceNewSession = false;
  let topicCreatedByCommand = false;

  if (parsedCommand) {
    const { command, args } = parsedCommand;

    if (command === 'start') {
      if (!args) {
        await reply(formatStartReply(integration.name));
        return { action: 'command', command: 'start' };
      }
      messageText = args;
    } else if (command === 'session') {
      const topicName = deriveTopicName(args);
      let topic;
      try {
        topic = await createForumTopic(integration.token, {
          chatId,
          name: topicName,
          baseUrl,
        });
      } catch (err) {
        logger.warn(
          { integrationId: integration.id, chatId, err: err?.message },
          'Failed to create Telegram forum topic for /session'
        );
        await reply(
          'Could not create a new thread here. Make sure Threaded Mode is enabled for this bot in @BotFather (Bot Settings -> Threads Settings -> Threaded Mode: ON), or use /new to start a fresh session in this chat.'
        );
        return { action: 'command', command: 'session', error: err?.message || 'topic_failed' };
      }

      if (topic?.message_thread_id == null) {
        await reply('Could not create a new thread. Try /new to start a fresh session here.');
        return { action: 'command', command: 'session', error: 'missing_thread_id' };
      }

      threadId = String(topic.message_thread_id);
      messageThreadId = topic.message_thread_id;
      topicCreatedByCommand = true;

      if (!args) {
        await reply(
          'New Baguette session thread created. Send your message here to start.',
          messageThreadId
        );
        return { action: 'command', command: 'session', message_thread_id: messageThreadId };
      }
      messageText = args;
      forceNewSession = true;
    } else if (command === 'new') {
      const existing = await findActiveThreadSession(
        app,
        integrationsService,
        integration,
        chatId,
        threadId,
        owner.id
      );
      if (existing) {
        await integrationsService.clearThreadSession(integration.id, chatId, threadId);
      }
      if (!args) {
        await reply(
          'Started a fresh conversation. Send your next message to begin a new Baguette session.'
        );
        return { action: 'command', command: 'new' };
      }
      messageText = args;
      forceNewSession = true;
    } else if (command === 'status') {
      const activeSession = await findActiveThreadSession(
        app,
        integrationsService,
        integration,
        chatId,
        threadId,
        owner.id
      );
      if (!activeSession) {
        await reply('No active Baguette session for this chat. Send a message to start one.');
        return { action: 'command', command: 'status', session_id: null };
      }
      const db = app.get('db');
      const builder = await getPrimaryBuilderAgent(db, activeSession.id);
      const builderStatus = builder?.status ?? activeSession.status ?? 'unknown';
      const title = activeSession.label || `Session #${activeSession.id}`;
      const link = integrationSessionUrl(integration.id, activeSession.id);
      await reply(
        `Active session: ${title} (#${activeSession.id})\nStatus: ${builderStatus}\n${link}`
      );
      return { action: 'command', command: 'status', session_id: activeSession.id };
    } else if (command === 'stop') {
      const activeSession = await findActiveThreadSession(
        app,
        integrationsService,
        integration,
        chatId,
        threadId,
        owner.id
      );
      if (!activeSession) {
        await reply('No active Baguette session to stop.');
        return { action: 'command', command: 'stop', session_id: null };
      }
      await app.service('sessions').stop({ id: activeSession.id }, { user: owner });
      await reply(`Stopped session #${activeSession.id}.`);
      return { action: 'command', command: 'stop', session_id: activeSession.id };
    } else if (command === 'archive') {
      if (messageThreadId == null) {
        await reply('Use /archive inside a session topic thread to archive that session.');
        return { action: 'command', command: 'archive', session_id: null };
      }
      const activeSession = await findActiveThreadSession(
        app,
        integrationsService,
        integration,
        chatId,
        threadId,
        owner.id
      );
      if (!activeSession) {
        await reply('No active Baguette session in this thread to archive.');
        return { action: 'command', command: 'archive', session_id: null };
      }
      await app
        .service('sessions')
        .archive({ id: activeSession.id }, { user: owner, skipTelegramTopicSync: true });
      await reply(`Archived session #${activeSession.id}.`);
      try {
        await closeForumTopic(integration.token, {
          chatId,
          messageThreadId,
          baseUrl,
        });
      } catch (err) {
        logger.warn(
          { integrationId: integration.id, sessionId: activeSession.id, err: err?.message },
          'Failed to close Telegram forum topic after /archive'
        );
      }
      return { action: 'command', command: 'archive', session_id: activeSession.id };
    }
  }

  // Messages sent in the root/main chat (outside any topic thread) automatically
  // spawn a dedicated Telegram topic thread for the new session, falling back to
  // flat-chat behavior if Threaded Mode is unavailable.
  if (!topicCreatedByCommand && messageThreadId == null) {
    try {
      const topic = await createForumTopic(integration.token, {
        chatId,
        name: deriveTopicName(messageText),
        baseUrl,
      });
      if (topic?.message_thread_id != null) {
        threadId = String(topic.message_thread_id);
        messageThreadId = topic.message_thread_id;
        forceNewSession = true;
      }
    } catch (err) {
      logger.warn(
        { integrationId: integration.id, chatId, err: err?.message },
        'Failed to auto-create Telegram forum topic; falling back to flat chat session'
      );
    }
  }

  void sendChatAction(integration.token, {
    chatId,
    action: 'typing',
    messageThreadId,
    baseUrl,
  });

  if (!forceNewSession) {
    const activeSession = await findActiveThreadSession(
      app,
      integrationsService,
      integration,
      chatId,
      threadId,
      owner.id
    );
    if (activeSession) {
      await applyTelegramOutboundSendModeFromUserText(app, activeSession, messageText, {
        user: owner,
      });
      await app
        .service('sessions')
        .createDefaultBuilderMessage(
          { id: activeSession.id, content: messageText },
          { user: owner }
        );
      return { action: 'continued', session_id: activeSession.id };
    }
  }

  const db = app.get('db');
  const defaults = await resolveInboundSessionModel(db, owner.id, userSettings);
  const integrationContext = {
    type: 'telegram',
    chat_id: chatId,
    chat_title: message.chat?.title ?? null,
    message_thread_id: messageThreadId ?? null,
    telegram_user_id: message.from?.id ?? null,
    telegram_username: message.from?.username ?? null,
    telegram_first_name: message.from?.first_name ?? null,
    outbound_send_mode: inferTelegramOutboundSendMode(messageText),
  };

  const createdSession = await app.service('sessions').create(
    {
      is_global: true,
      integration_id: integration.id,
      integration_context_json: JSON.stringify(integrationContext),
      initial_prompt: messageText,
      ...defaults,
    },
    { user: owner }
  );

  await integrationsService.setThreadSession(integration.id, chatId, threadId, createdSession.id);
  return { action: 'created', session_id: createdSession.id };
}
