import { extractMcpTextContent } from './shellToolResult.js';

/** Loose shape of parsed MCP JSON results consumed by chat MCP blocks. */
export type McpResultData = {
  issue?: { severity?: string; title?: string; id?: string | number };
  ok?: boolean;
  message?: string;
  url?: string;
  [key: string]: unknown;
};

function parseJsonObject(text: unknown): McpResultData | null {
  if (typeof text !== 'string' || !text.trim().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as McpResultData) : null;
  } catch {
    return null;
  }
}

function mcpDataHasPayload(data: Record<string, unknown>): boolean {
  return (
    data.todo != null ||
    data.todos != null ||
    data.markdown != null ||
    data.agent_id != null ||
    data.ref != null ||
    data.subagent != null ||
    data.taskId != null ||
    data.task_id != null ||
    data.ok === true ||
    data.ok === false ||
    data.error != null ||
    data.approval_requested === true ||
    data.approval_requested === false ||
    data.approval_outcome != null
  );
}

function mergeContentBlocksWithFields(
  obj: Record<string, unknown>,
  fromBlocks: McpResultData
): McpResultData {
  const { content: _content, ...fields } = obj;
  return { ...fromBlocks, ...fields };
}

function parsedFromMcpTextBlocks(obj: Record<string, unknown>): McpResultData | null {
  const mcpText = extractMcpTextContent(obj);
  if (!mcpText) return null;
  const trimmed = mcpText.trim();
  if (!trimmed.startsWith('{')) return null;
  return parseJsonObject(trimmed);
}

/** Codex ACP stores JSON-RPC `{ result: CallToolResult, error }` around MCP content. */
function peelJsonRpcMcpResult(obj: unknown): McpResultData | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const callResult = (obj as { result?: unknown }).result;
  if (!callResult || typeof callResult !== 'object' || Array.isArray(callResult)) return null;
  const inner = callResult as Record<string, unknown>;
  const fromBlocks = parsedFromMcpTextBlocks(inner);
  if (fromBlocks) return fromBlocks;
  if (typeof inner.content === 'string') return parseJsonObject(inner.content);
  if (mcpDataHasPayload(inner)) return inner as McpResultData;
  return null;
}

/** Unwrap Baguette MCP tool results (plain JSON or `{ content: [{ type: 'text', text }] }`). */
export function parseMcpJsonResult(result: unknown): McpResultData | null {
  if (result == null) return null;
  if (typeof result === 'object') {
    const obj = result as McpResultData & { data?: unknown; content?: unknown };
    const fromMcpBlocks = parsedFromMcpTextBlocks(obj as Record<string, unknown>);
    const fromContent = parseJsonObject(obj.content);

    if (obj.data != null && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
      const data = obj.data as Record<string, unknown>;
      const fromDataRpc = peelJsonRpcMcpResult(data);
      if (fromDataRpc) return fromDataRpc;
      if (mcpDataHasPayload(data)) {
        const base = fromMcpBlocks ?? fromContent;
        return base ? { ...base, ...data } : (data as McpResultData);
      }
      const fromDataBlocks = parsedFromMcpTextBlocks(data);
      if (fromDataBlocks) {
        return mergeContentBlocksWithFields(data, fromDataBlocks);
      }
    }

    const fromRpc = peelJsonRpcMcpResult(obj);
    if (fromRpc) return fromRpc;
    if (fromMcpBlocks) {
      const peeledBlocks = peelJsonRpcMcpResult(fromMcpBlocks);
      if (peeledBlocks) return peeledBlocks;
      return mergeContentBlocksWithFields(obj as Record<string, unknown>, fromMcpBlocks);
    }
    if (fromContent) return peelJsonRpcMcpResult(fromContent) ?? fromContent;
    return obj;
  }
  if (typeof result !== 'string' || !result.trim()) return null;
  return parseJsonObject(result);
}
