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

function parseJsonDict(value) {
  if (typeof value !== 'string' || !value.trim().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(value);
    return isDict(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function nestedArgsDict(inp) {
  if (isDict(inp.arguments)) return inp.arguments;
  if (isDict(inp.Arguments)) return inp.Arguments;
  if (isDict(inp.args)) return inp.args;
  return parseJsonDict(inp.arguments) ?? parseJsonDict(inp.Arguments);
}

/**
 * Codex ACP persists MCP params as `{ tool, arguments: { ...fields } }`.
 * Lift dict `arguments` / `Arguments` / `args` to the top level. Leave array
 * `args` alone (RunTask extra CLI args).
 *
 * @param {unknown} args
 * @returns {Record<string, unknown>}
 */
export function flattenMcpToolArgs(args) {
  if (!isDict(args)) return {};
  const nested = nestedArgsDict(args);
  if (!nested) return args;
  const { arguments: _arguments, Arguments: _Arguments, args: strippedArgs, ...rest } = args;
  const out = { ...nested, ...rest };
  if (!isDict(args.arguments) && !isDict(args.Arguments) && strippedArgs !== undefined) {
    out.args = strippedArgs;
  }
  return out;
}

/**
 * AskUserQuestions payload from MCP args. Codex ACP nests fields under
 * `arguments`; Cursor uses `args`. Also accepts a JSON-string `questions`
 * value and `{ questions: [...] }` double-wrap.
 *
 * @param {unknown} args
 * @returns {unknown[]}
 */
export function questionsFromMcpToolArgs(args) {
  const flat = flattenMcpToolArgs(args);
  let questions = flat.questions;
  if (typeof questions === 'string') {
    try {
      questions = JSON.parse(questions);
    } catch {
      return [];
    }
  }
  if (isDict(questions) && Array.isArray(questions.questions)) {
    questions = questions.questions;
  }
  return Array.isArray(questions) ? questions : [];
}

function innerToolFields(inp) {
  const nestedFromArguments = nestedArgsDict(inp);
  const nested = nestedFromArguments ?? {};
  const {
    ServerName: _sn,
    serverName: _sn2,
    server: _sn3,
    ToolName: _tn,
    toolName: _tn2,
    tool: _tool,
    Arguments: _args1,
    arguments: _argsLower,
    args: strippedArgs,
    toolSummary: _ts,
    ...rest
  } = inp;
  const { tool: nestedTool, toolName: nestedToolName, toolSummary: _nts, ...fields } = nested;
  const tool = strOrNull(_tn2 ?? _tn ?? _tool ?? nestedTool ?? nestedToolName);
  const server = strOrNull(_sn ?? _sn2 ?? _sn3);
  const out = { ...fields, ...rest };
  if (!nestedFromArguments && strippedArgs !== undefined) {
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
    return { name: rawName, args: flattenMcpToolArgs(isDict(args) ? args : {}) };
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
