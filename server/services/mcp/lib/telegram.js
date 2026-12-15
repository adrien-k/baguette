import { sendMessage as telegramSendMessage } from '../../telegram.js';
import {
  escapeTelegramHtml,
  sanitizeTelegramHtml,
  normalizeParseMode,
} from '../../telegram-format.js';
import { loadSessionSlackFooterUsageSummary } from '../../pr-footer-usage.js';
import { PUBLIC_HOST } from '../../../config.js';
import { fail } from './result.js';

/** Enabled global Telegram integrations with a usable bot token (internal = decrypted). */
export async function loadConfiguredTelegramIntegrations(app) {
  if (!app?.service) return [];
  try {
    const service = app.service('integrations');
    if (!service?.find) return [];
    const result = await service.find({
      paginate: false,
      query: { type: 'telegram', enabled: 1 },
    });
    const rows = Array.isArray(result) ? result : (result?.data ?? []);
    return rows.filter(
      (row) => row && row.type === 'telegram' && Boolean(row.enabled) && Boolean(row.token)
    );
  } catch {
    return [];
  }
}

/**
 * True for a Telegram inbound conversation session (the global session serving a Telegram
 * topic/chat). Slack-spawned children inherit a Slack `integration_id` without context type and
 * must not be treated as Telegram conversations.
 */
export function isTelegramConversationSession(session, telegramIntegrations = []) {
  if (!session?.is_global || session?.integration_id == null) return false;
  const type = parseIntegrationContext(session.integration_context_json).type;
  if (type === 'slack') return false;
  if (type === 'telegram') return true;
  return telegramIntegrations.some((row) => String(row.id) === String(session.integration_id));
}

/** Safely parse `session.integration_context_json` into a plain object. */
export function parseIntegrationContext(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function formatTelegramIntegrationList(integrations) {
  return integrations.map((item) => `"${item.name}"`).join(', ');
}

function buildTelegramIntegrationHint(integrations) {
  if (integrations.length > 1) {
    return `One of: ${formatTelegramIntegrationList(integrations)}.`;
  }
  if (integrations.length === 1) {
    return `Defaults to "${integrations[0].name}".`;
  }
  return 'Configured in Settings → Integrations.';
}

function normalizeNonEmptyString(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

function sessionUrl(session) {
  if (session?.integration_id != null) {
    return `${PUBLIC_HOST}/integrations/${session.integration_id}/sessions/${session.id}`;
  }
  return `${PUBLIC_HOST}/sessions/${session.id}`;
}

/** Telegram failures are expected (bad chat, blocked bot, revoked token) — report them, don't crash the turn. */
export function telegramHandler(handler) {
  return async (args) => {
    try {
      return await handler(args);
    } catch (err) {
      return fail(err?.message || String(err));
    }
  };
}

export function createTelegramHelpers(ctx) {
  const { app, getSession, describeAgent, telegramIntegrations: initialIntegrations = [] } = ctx;
  const db = app.get('db');

  const telegramIntegrationHint = buildTelegramIntegrationHint(initialIntegrations);

  /**
   * Picks a Telegram integration by name, originating session integration, or sole configured integration.
   * Reloads fresh user integrations so changes mid-session take effect immediately.
   */
  const resolveTelegramIntegration = async (integrationName, session) => {
    const integrations = await loadConfiguredTelegramIntegrations(app);
    if (!integrations.length) {
      throw new Error(
        'Telegram is not configured. Ask an admin to configure a Telegram bot in Admin → Telegram.'
      );
    }

    const requestedName = normalizeNonEmptyString(integrationName);
    if (requestedName) {
      const exact = integrations.find((item) => item.name === requestedName);
      if (exact) return exact;
      const lower = requestedName.toLowerCase();
      const caseInsensitive = integrations.find((item) => item.name.toLowerCase() === lower);
      if (caseInsensitive) return caseInsensitive;
      throw new Error(
        `Unknown Telegram integration "${requestedName}". Available: ${formatTelegramIntegrationList(integrations)}.`
      );
    }

    if (session?.integration_id != null) {
      const originating = integrations.find(
        (item) => Number(item.id) === Number(session.integration_id)
      );
      if (originating) return originating;
    }

    if (integrations.length === 1) {
      return integrations[0];
    }

    throw new Error(
      `Multiple Telegram integrations configured (${formatTelegramIntegrationList(integrations)}). Pass \`integration\` to choose one.`
    );
  };

  /**
   * Resolves target `chatId` and optional `messageThreadId`:
   * explicit args → originating Telegram session context → user's `user_telegram_settings.default_chat_id`.
   */
  const resolveTargetChat = async (integration, session, { chatId, messageThreadId } = {}) => {
    const context = parseIntegrationContext(session?.integration_context_json);
    const isOriginatingIntegration =
      session?.integration_id != null && Number(session.integration_id) === Number(integration.id);

    let resolvedChatId = normalizeNonEmptyString(chatId);
    if (!resolvedChatId && isOriginatingIntegration) {
      resolvedChatId = normalizeNonEmptyString(context.chat_id);
    }
    if (!resolvedChatId && session?.user_id != null) {
      try {
        const perAppService = app.services?.['user-integration-settings'];
        if (perAppService && integration?.id != null) {
          const perApp = await perAppService.getForUserAndIntegration(
            session.user_id,
            integration.id
          );
          resolvedChatId = normalizeNonEmptyString(perApp?.default_chat_id);
        }
      } catch {
        resolvedChatId = null;
      }
      if (!resolvedChatId) {
        try {
          const userSettings = await app
            .service('user-telegram-settings')
            .getForUser(session.user_id);
          resolvedChatId = normalizeNonEmptyString(userSettings?.default_chat_id);
        } catch {
          resolvedChatId = null;
        }
      }
    }
    if (!resolvedChatId) {
      throw new Error(
        'Provide chat_id or configure a Default chat ID in Settings → Telegram (or send a DM to the bot).'
      );
    }

    let resolvedThreadId;
    if (messageThreadId !== undefined && messageThreadId !== null && messageThreadId !== '') {
      resolvedThreadId = messageThreadId;
    } else if (
      isOriginatingIntegration &&
      context.chat_id != null &&
      String(resolvedChatId) === String(context.chat_id) &&
      context.message_thread_id !== undefined &&
      context.message_thread_id !== null &&
      context.message_thread_id !== ''
    ) {
      resolvedThreadId = context.message_thread_id;
    }

    return {
      chatId: resolvedChatId,
      messageThreadId: resolvedThreadId,
    };
  };

  /**
   * Keeps replies to the originating Telegram chat clean, and adds a concise Baguette session footer
   * when sending proactively from a repo session or another chat/session.
   */
  const formatTelegramText = async (text, session, integration, targetChatId, parseMode) => {
    const context = parseIntegrationContext(session?.integration_context_json);
    const isOriginatingIntegration =
      session?.integration_id != null &&
      integration?.id != null &&
      Number(session.integration_id) === Number(integration.id);
    const isOriginatingChat =
      isOriginatingIntegration &&
      context.chat_id != null &&
      String(targetChatId) === String(context.chat_id);

    const processedText = parseMode === 'HTML' ? sanitizeTelegramHtml(text) : text;

    if (isOriginatingChat) {
      return processedText;
    }

    const usageSummary = db
      ? await loadSessionSlackFooterUsageSummary(db, session).catch(() => null)
      : null;
    const details = usageSummary ?? describeAgent(session);
    if (parseMode === 'HTML') {
      const safeDetails = escapeTelegramHtml(details);
      const url = sessionUrl(session);
      return `${processedText}\n\n— via baguette#${session.id} · ${safeDetails}\n<a href="${url}">${url}</a>`;
    }
    return `${processedText}\n\n— via baguette#${session.id} · ${details}\n${sessionUrl(session)}`;
  };

  return {
    telegramIntegrationHint,
    resolveTelegramIntegration,
    resolveTargetChat,
    formatTelegramText,
    telegramSendMessage,
    normalizeParseMode,
    escapeTelegramHtml,
    sanitizeTelegramHtml,
    getSession,
  };
}
