import { BadRequest } from 'feathers/errors';
import { parseIntegrationContext } from './mcp/lib/telegram.js';

export const TELEGRAM_OUTBOUND_SEND_MODE = Object.freeze({
  ALL_MESSAGES: 'all_messages',
  MCP: 'mcp',
});

/**
 * @param {unknown} value
 * @returns {'all_messages' | 'mcp'}
 */
export function normalizeTelegramOutboundSendMode(value) {
  if (value === null || value === undefined || value === '') {
    return TELEGRAM_OUTBOUND_SEND_MODE.ALL_MESSAGES;
  }
  if (typeof value !== 'string') {
    throw new BadRequest("outbound_send_mode must be 'all_messages' or 'mcp'");
  }
  const trimmed = value.trim();
  if (
    trimmed === TELEGRAM_OUTBOUND_SEND_MODE.ALL_MESSAGES ||
    trimmed === TELEGRAM_OUTBOUND_SEND_MODE.MCP
  ) {
    return trimmed;
  }
  throw new BadRequest("outbound_send_mode must be 'all_messages' or 'mcp'");
}

/** @param {{ outbound_send_mode?: unknown } | null | undefined} record */
export function telegramOutboundSendModeFromRecord(record) {
  try {
    return normalizeTelegramOutboundSendMode(record?.outbound_send_mode);
  } catch {
    return TELEGRAM_OUTBOUND_SEND_MODE.ALL_MESSAGES;
  }
}

export function telegramOutboundSendModeFromSession(session) {
  const context = parseIntegrationContext(session?.integration_context_json);
  return telegramOutboundSendModeFromRecord(context);
}

export function isTelegramMcpSendMode(mode) {
  return mode === TELEGRAM_OUTBOUND_SEND_MODE.MCP;
}

/**
 * Infer sparse-notify intent from a user message (per conversation, not a global setting).
 * Default is to forward every assistant reply.
 *
 * @param {unknown} text
 * @returns {'all_messages' | 'mcp'}
 */
export function inferTelegramOutboundSendMode(text) {
  if (typeof text !== 'string') return TELEGRAM_OUTBOUND_SEND_MODE.ALL_MESSAGES;
  const t = text.trim().toLowerCase();
  if (!t) return TELEGRAM_OUTBOUND_SEND_MODE.ALL_MESSAGES;

  const sparseNotify =
    /\b(send|message|ping|notify|text|dm)\s+me\b[\s\S]{0,120}\b(if|when|unless)\b/.test(t) ||
    /\blet me know\b[\s\S]{0,120}\b(if|when|unless)\b/.test(t) ||
    /\bonly\s+(send|message|ping|notify|reply)\b/.test(t) ||
    /\b(don't|do not|no need to)\s+(reply|message|send|notify)\b/.test(t) ||
    /\b(silent|no reply|don't reply|do not reply)\b[\s\S]{0,60}\b(unless|except|if)\b/.test(t);
  if (sparseNotify) return TELEGRAM_OUTBOUND_SEND_MODE.MCP;
  return TELEGRAM_OUTBOUND_SEND_MODE.ALL_MESSAGES;
}

/**
 * Live per-session preference for Telegram-originated conversations.
 * Missing context defaults to forwarding every assistant message.
 *
 * @param {{ app?: { get?: Function }, db?: import('knex').Knex, session?: { id?: unknown, integration_context_json?: unknown } }} opts
 * @returns {Promise<'all_messages' | 'mcp'>}
 */
export async function resolveTelegramOutboundSendMode({ app, db, session } = {}) {
  if (!session) return TELEGRAM_OUTBOUND_SEND_MODE.ALL_MESSAGES;

  const sessionId = Number(session.id);
  const knex = db ?? (typeof app?.get === 'function' ? app.get('db') : null);
  if (knex && Number.isInteger(sessionId) && sessionId > 0) {
    try {
      const fresh = await knex('sessions').where({ id: sessionId }).first();
      if (fresh) return telegramOutboundSendModeFromSession(fresh);
    } catch {
      // Fall through to the in-memory session row.
    }
  }

  return telegramOutboundSendModeFromSession(session);
}

/**
 * Persist send mode on the Telegram session's integration context (Feathers sessions.patch).
 *
 * @param {import('feathers').Application} app
 * @param {object} session
 * @param {unknown} mode
 * @param {{ user?: { id?: unknown } }} [opts]
 * @returns {Promise<'all_messages' | 'mcp'>}
 */
export async function persistTelegramOutboundSendMode(app, session, mode, { user } = {}) {
  const normalized = normalizeTelegramOutboundSendMode(mode);
  const context = parseIntegrationContext(session?.integration_context_json);
  if (context.outbound_send_mode === normalized) return normalized;

  const nextJson = JSON.stringify({ ...context, outbound_send_mode: normalized });
  const sessions = app?.service?.('sessions');
  if (typeof sessions?.patch !== 'function' || session?.id == null) {
    throw new Error('Cannot persist Telegram outbound send mode');
  }
  await sessions.patch(
    session.id,
    { integration_context_json: nextJson },
    { user: user ?? { id: session.user_id } }
  );
  session.integration_context_json = nextJson;
  return normalized;
}

/**
 * Sticky upgrade: if this user message is sparse-notify intent, set the session to mcp.
 * Does not downgrade an existing mcp conversation back to all_messages.
 *
 * @returns {Promise<'all_messages' | 'mcp'>}
 */
export async function applyTelegramOutboundSendModeFromUserText(app, session, text, opts = {}) {
  const inferred = inferTelegramOutboundSendMode(text);
  const current = telegramOutboundSendModeFromSession(session);
  if (inferred === TELEGRAM_OUTBOUND_SEND_MODE.MCP && current !== inferred) {
    return persistTelegramOutboundSendMode(app, session, inferred, opts);
  }
  return current;
}
