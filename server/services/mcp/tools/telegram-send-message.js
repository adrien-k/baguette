import { z } from 'zod';
import { ok } from '../lib/result.js';
import { telegramHandler, createTelegramHelpers } from '../lib/telegram.js';

export function createTelegramSendMessageTool(ctx) {
  const telegram = createTelegramHelpers(ctx);
  return {
    name: 'TelegramSendMessage',
    description:
      'Send a message to a Telegram chat — either to reply to the user in a Telegram-originated ' +
      'session or to post updates/notifications from any repo or global session. Defaults to the ' +
      'originating Telegram chat (in Telegram sessions) or the configured integration default chat.',
    schema: {
      text: z.string().min(1).describe('Message text to send to Telegram'),
      chat_id: z
        .string()
        .optional()
        .describe(
          'Target Telegram chat ID. Defaults to your configured default chat ID in Settings → Integrations.'
        ),
      integration: z
        .string()
        .optional()
        .describe(`Telegram integration to send through. ${telegram.telegramIntegrationHint}`),
      message_thread_id: z
        .number()
        .int()
        .optional()
        .describe('Optional Telegram forum topic thread ID'),
      silent: z.boolean().optional().describe('Send without notification sound'),
      parse_mode: z
        .string()
        .optional()
        .describe(
          'Optional Telegram parse mode: "HTML", "MarkdownV2", or "Markdown". Defaults to plain text (none). ' +
            'When "HTML", use Telegram-supported tags (<b>, <i>, <code>, <pre>, <a href="...">). ' +
            'On entity parse error, Telegram automatically falls back to plain text.'
        ),
    },
    handler: telegramHandler(
      async ({
        text,
        chat_id,
        integration: integrationName,
        message_thread_id,
        silent,
        parse_mode,
      }) => {
        const session = await telegram.getSession();
        const integration = await telegram.resolveTelegramIntegration(integrationName, session);
        const { chatId, messageThreadId } = await telegram.resolveTargetChat(integration, session, {
          chatId: chat_id,
          messageThreadId: message_thread_id,
        });
        const normalizedParseMode = telegram.normalizeParseMode(parse_mode);
        const formattedText = await telegram.formatTelegramText(
          text,
          session,
          integration,
          chatId,
          normalizedParseMode
        );
        const sent = await telegram.telegramSendMessage(integration.token, {
          chatId,
          text: formattedText,
          messageThreadId,
          disableNotification: Boolean(silent),
          parseMode: normalizedParseMode,
          baseUrl: integration.config?.api_base_url,
        });
        return ok({
          message_id: sent.message_id,
          chat_id: sent.chat_id,
          integration: integration.name,
          integration_id: integration.id,
        });
      }
    ),
  };
}
