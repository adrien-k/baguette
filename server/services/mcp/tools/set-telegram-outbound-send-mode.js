import { z } from 'zod';
import { ok, fail } from '../lib/result.js';
import { parseIntegrationContext } from '../lib/telegram.js';
import { normalizeTelegramOutboundSendMode } from '../../telegram-outbound-send-mode.js';

export function createSetTelegramOutboundSendModeTool(ctx) {
  return {
    name: 'SetTelegramOutboundSendMode',
    description:
      'Set how this Telegram conversation delivers replies. Use `mcp` when the user wants ' +
      'messages only on precise occasions (for example: check open sessions and notify them ' +
      'only if something needs attention). Use `all_messages` (default) for a normal ' +
      'back-and-forth chat where every assistant reply is forwarded to Telegram. Call this as ' +
      'soon as user intent is clear, before writing user-facing assistant text.',
    schema: {
      mode: z
        .enum(['all_messages', 'mcp'])
        .describe(
          '`all_messages` forwards every assistant reply. `mcp` sends only via TelegramSendMessage.'
        ),
    },
    handler: async ({ mode }) => {
      const session = await ctx.getSession();
      if (!session?.integration_id || !session?.is_global) {
        return fail(
          'SetTelegramOutboundSendMode is only available in Telegram-originated sessions.'
        );
      }
      const normalized = normalizeTelegramOutboundSendMode(mode);
      const context = parseIntegrationContext(session.integration_context_json);
      await ctx.patchSession({
        integration_context_json: JSON.stringify({
          ...context,
          outbound_send_mode: normalized,
        }),
      });
      return ok({ outbound_send_mode: normalized });
    },
  };
}
