/**
 * Cross-reference for Baguette tools that pause for user approval and how they
 * surface in Telegram-linked sessions.
 *
 * When you add a new approval-gated MCP tool:
 * 1. `APPROVAL_GATED_BAGUETTE_TOOLS` in `shared/baguette-mcp-tool-names.js`
 * 2. Pin / dock card in `shared/interactive-tools-dock.js`
 * 3. If Telegram users should act without opening the web UI, add a row below and
 *    implement `server/services/telegram-<feature>-approval.js` (send + callback),
 *    wire it in `server/services/telegram-turn-fallback.js` (`handleTelegramTurnTerminal`)
 *    and `server/services/telegram-inbound.js` (callback_query chain), plus
 *    `server/services/__tests__/telegram-inbound.test.js`.
 */
import { baguetteMcpShortName } from './baguette-mcp-tool-names.js';
import { parseMcpJsonResult } from './parse-mcp-json-result.js';

/**
 * @typedef {{ tool: string, telegramHandler: string | null, notes?: string }} TelegramInteractiveApprovalEntry
 */

/** @type {TelegramInteractiveApprovalEntry[]} */
export const TELEGRAM_INTERACTIVE_APPROVAL_TOOLS = [
  {
    tool: 'AskUserQuestions',
    telegramHandler: 'server/services/telegram-ask-user.js',
    notes: 'kind ask_user, not MCP',
  },
  {
    tool: 'CreateSession',
    telegramHandler: 'server/services/telegram-create-session-approval.js',
  },
  {
    tool: 'RequestMcpServer',
    telegramHandler: 'server/services/telegram-request-mcp-server-approval.js',
  },
  {
    tool: 'GitPush',
    telegramHandler: 'server/services/telegram-git-push-approval.js',
  },
  {
    tool: 'CreateAgentMessage',
    telegramHandler: 'server/services/telegram-session-action-approval.js',
  },
  {
    tool: 'CreateSessionMessage',
    telegramHandler: 'server/services/telegram-session-action-approval.js',
  },
];

function parseJsonObject(value) {
  if (!value) return null;
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    return null;
  }
  return null;
}

function mcpToolMatches(parsed, row, toolShortName) {
  const isToolCall = row?.type === 'tool_call' || parsed.type === 'tool_call';
  if (!isToolCall || parsed.kind !== 'mcp') return false;
  const shortName = baguetteMcpShortName(parsed.name);
  if (shortName === toolShortName) return true;
  return parsed.args?.tool === toolShortName;
}

/**
 * Last pending MCP tool_call in the turn waiting on user approval.
 * @param {object[]} messages
 * @param {string} toolShortName PascalCase Baguette MCP tool name
 * @returns {{ rowId: number | null, data: object } | null}
 */
export function extractPendingMcpToolApproval(messages, toolShortName) {
  if (!Array.isArray(messages) || !toolShortName) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const row = messages[i];
    const parsed = parseJsonObject(row?.message_json);
    if (!parsed || !mcpToolMatches(parsed, row, toolShortName)) continue;

    const data = parseMcpJsonResult(parsed.result);
    if (
      data?.approval_requested === true &&
      typeof data.request_id === 'string' &&
      data.request_id &&
      !(typeof data.approval_outcome === 'string' && data.approval_outcome)
    ) {
      return { rowId: row?.id ?? null, data };
    }
  }
  return null;
}

/**
 * Pending CreateAgentMessage / CreateSessionMessage approval (same handler).
 * @param {object[]} messages
 * @returns {{ rowId: number | null, data: object, tool: string } | null}
 */
export function extractPendingSessionActionApproval(messages) {
  for (const tool of ['CreateAgentMessage', 'CreateSessionMessage']) {
    const found = extractPendingMcpToolApproval(messages, tool);
    if (found) {
      const toolName =
        typeof found.data.tool === 'string' && found.data.tool ? found.data.tool : tool;
      return { ...found, tool: toolName };
    }
  }
  return null;
}
