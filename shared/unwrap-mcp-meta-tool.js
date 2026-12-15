/**
 * Antigravity emits a `call_mcp_tool` meta-tool; Cursor uses `mcp`.
 * Older turns also persisted those as kind `generic` with `{ label, detail, input }`.
 */

import { BAGUETTE_MCP_TOOL_NAMES } from './baguette-mcp-tool-names.js';

function isDict(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function strOrNull(value) {
  if (value == null) return null;
  const s = String(value);
  return s === '' ? null : s;
}

function isAskUserTool(tool) {
  return tool === 'AskUserQuestions' || tool === 'AskUserQuestion';
}

function isBaguetteTool(tool) {
  return Boolean(tool && (BAGUETTE_MCP_TOOL_NAMES.has(tool) || isAskUserTool(tool)));
}

/**
 * Generic ACP mapping stores `{ label, detail, input: rawAcp }`.
 * Antigravity sometimes nests the MCP envelope under `input` as well.
 * @param {unknown} args
 * @returns {Record<string, unknown>}
 */
export function peelGenericToolArgs(args) {
  if (!isDict(args)) return {};
  const nested = args.input;
  if (!isDict(nested)) return args;
  const envelopeInNested =
    nested.ServerName != null || nested.ToolName != null || nested.toolName != null;
  const envelopeOnSelf = args.ServerName != null || args.ToolName != null || args.toolName != null;
  if (envelopeInNested && !envelopeOnSelf) return nested;
  if ((args.label === 'call_mcp_tool' || args.label === 'mcp') && !envelopeOnSelf) {
    return nested;
  }
  return args;
}

function innerToolFields(inp) {
  const nestedFromArguments = isDict(inp.Arguments) ? inp.Arguments : null;
  const nestedFromArgs = isDict(inp.args) ? inp.args : null;
  const nested = nestedFromArguments ?? nestedFromArgs ?? {};
  const {
    ServerName: _sn,
    serverName: _sn2,
    server: _sn3,
    ToolName: _tn,
    toolName: _tn2,
    tool: _tool,
    Arguments: _args1,
    args: strippedArgs,
    toolSummary: _ts,
    ...rest
  } = inp;
  const { tool: nestedTool, toolName: nestedToolName, toolSummary: _nts, ...fields } = nested;
  const tool = strOrNull(_tn2 ?? _tn ?? _tool ?? nestedTool ?? nestedToolName);
  const server = strOrNull(_sn ?? _sn2 ?? _sn3);
  const out = { ...fields, ...rest };
  if (!nestedFromArguments && !nestedFromArgs && strippedArgs !== undefined) {
    out.args = strippedArgs;
  }
  return { tool, server, fields: out };
}

function isMetaToolName(name) {
  if (!name) return true;
  if (name === 'call_mcp_tool' || name === 'mcp' || name === 'generic') return true;
  return /^mcp[ _-]?tool[ _-]?call$/i.test(name);
}

/**
 * Flatten `call_mcp_tool` / `mcp` envelopes. Baguette tools become
 * `mcp__baguette__<Tool>` with the inner arguments at the top level.
 *
 * @param {string | null | undefined} name
 * @param {unknown} args
 * @returns {{ name: string; args: Record<string, unknown> }}
 */
export function unwrapMcpMetaToolCall(name, args) {
  const rawName = typeof name === 'string' ? name.trim() : '';
  const inp = peelGenericToolArgs(args);
  const { tool, server, fields } = innerToolFields(inp);
  const looksLikeMeta = isMetaToolName(rawName) || (server != null && tool != null);

  if (!looksLikeMeta) {
    return { name: rawName, args: isDict(args) ? args : {} };
  }

  if ((server === 'baguette' || (!server && isBaguetteTool(tool))) && tool) {
    // Cursor persists the `mcp` meta-tool name; Antigravity `call_mcp_tool` becomes mcp__baguette__.
    const outName = rawName === 'mcp' ? 'mcp' : `mcp__baguette__${tool}`;
    return { name: outName, args: { tool, ...fields } };
  }
  if (tool) {
    return { name: rawName || 'call_mcp_tool', args: { tool, ...fields } };
  }
  return { name: rawName, args: isDict(args) ? args : {} };
}
