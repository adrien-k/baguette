/**
 * Collect in-flight tool_use blocks (no stitched tool_result yet) for chat status UI.
 */

import { findLastTurnStartIndex } from './turn-model.js';
import { isInteractiveDockToolCall } from './interactive-tools-dock.js';
import { toolCallViewId } from './tool-dock-ids.js';
import { isBashToolName, resolveBashCommand } from './resolve-bash-command.js';
import { unwrapMcpMetaToolCall } from './unwrap-mcp-meta-tool.js';

function stripWorktreePath(filePath, sessionPath) {
  if (!filePath || !sessionPath) return filePath;
  const root = sessionPath.endsWith('/') ? sessionPath.slice(0, -1) : sessionPath;
  if (filePath === root || filePath.startsWith(`${root}/`)) {
    return filePath === root ? '.' : `.${filePath.slice(root.length)}`;
  }
  return filePath;
}

function normalizeBlock(block) {
  // The block's `name` is already canonical PascalCase (the typed row stores
  // it that way). Meta-tools (`mcp`, `call_mcp_tool`) nest the real tool in args.
  const unwrapped = unwrapMcpMetaToolCall(block.name, block.input ?? {});
  if (unwrapped.name.startsWith('mcp__baguette__') || unwrapped.name === 'mcp') {
    const { tool, ...input } = unwrapped.args;
    const toolName = tool ?? unwrapped.name.replace(/^mcp__baguette__/, '') ?? 'mcp';
    return {
      name: `mcp__baguette__${toolName}`,
      input,
    };
  }
  return { name: block.name, kind: block.kind, input: block.input ?? {} };
}

/**
 * @param {object} block - tool_use content block (possibly with result stitched)
 * @param {{ sessionPath?: string }} [opts]
 * @returns {{ label: string; detail?: string }}
 */
export function runningToolDisplay(block, opts = {}) {
  const { sessionPath } = opts;
  const { name, kind, input } = normalizeBlock(block);

  if (name.startsWith('mcp__baguette__')) {
    const short = name.replace('mcp__baguette__', '');
    if (short === 'RunTask') {
      const label = input.label ?? short;
      const args = input.args;
      const detail = Array.isArray(args) && args.length > 0 ? args.join(' ') : undefined;
      return { label, detail };
    }
    if (short === 'PrUpsert') {
      return { label: 'PrUpsert', detail: input.title };
    }
    if (short === 'UpdateSession') {
      return { label: 'UpdateSession', detail: input.label ?? input.title };
    }
    if (short === 'PrComment') {
      const body = input.body ?? '';
      const preview = body.length > 48 ? `${body.slice(0, 45)}…` : body;
      const path = input.path;
      const line = input.line;
      const detail = path && line != null ? `${path}:${line}` : preview || undefined;
      return { label: path && line != null ? 'PrComment (inline)' : 'PrComment', detail };
    }
    if (short === 'EditPrComment') {
      const body = input.body ?? '';
      return { label: 'EditPrComment', detail: body.length > 48 ? `${body.slice(0, 45)}…` : body };
    }
    if (short === 'PrReview') {
      return {
        label: `PrReview:${input.event ?? ''}`,
        detail: input.body?.slice(0, 48),
      };
    }
    if (short === 'GitFetch') {
      return { label: short, detail: input.branch };
    }
    if (short === 'PrWorkflowLogs') {
      const parts = [];
      if (input.runId != null) parts.push(`run ${input.runId}`);
      if (input.jobName) parts.push(input.jobName);
      else if (input.jobId != null) parts.push(`job ${input.jobId}`);
      return { label: short, detail: parts.length ? parts.join(' · ') : undefined };
    }
    if (short === 'AwaitDetachedTask') {
      const taskId = input.taskId;
      return {
        label: 'AwaitDetachedTask',
        detail: taskId != null ? `task ${taskId}` : undefined,
      };
    }
    return { label: short };
  }

  if (name === 'Bash' || isBashToolName(name)) {
    const command = resolveBashCommand(input) || input.command || '';
    const firstLine =
      command
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean) ?? '';
    const trimmed = firstLine.length > 72 ? `${firstLine.slice(0, 69)}…` : firstLine;
    return { label: 'Bash', detail: trimmed || undefined };
  }

  if (name === 'Task' || name === 'Agent') {
    const desc = input.description ?? 'Task';
    const sub = input.subagent_type;
    return {
      label: name,
      detail: sub ? `${desc} (${sub})` : desc,
    };
  }

  if (name === 'Read' || name === 'Write' || name === 'Edit') {
    const path = input.file_path ?? input.path;
    return {
      label: name,
      detail: path ? stripWorktreePath(path, sessionPath) : undefined,
    };
  }

  if (name === 'Glob' || name === 'ls') {
    return { label: name === 'ls' ? 'Glob' : name, detail: input.pattern ?? input.path };
  }

  if (name === 'Grep' || name === 'semSearch') {
    const pattern = input.pattern ?? input.query;
    const path = input.path ? stripWorktreePath(input.path, sessionPath) : null;
    const detail = [pattern, path].filter(Boolean).join(' ') || undefined;
    return { label: name === 'semSearch' ? 'Grep' : name, detail };
  }

  if (kind === 'todo' || name === 'TodoWrite') {
    const inProgress = (input.todos ?? []).find((t) => t.status === 'in_progress');
    return {
      label: 'Todo',
      detail: inProgress?.content ?? undefined,
    };
  }

  return { label: name };
}

/**
 * A typed `tool_call` view that is still in flight (no result yet, status not terminal).
 * @param {object} msg - parsed ChatMessageView
 */
function isRunningToolCallView(msg) {
  if (msg.type !== 'tool_call') return false;
  if (msg.tool_status === 'completed' || msg.tool_status === 'error') return false;
  return msg.result == null;
}

export { toolCallViewId, hasHumanUserReplyAfter } from './tool-dock-ids.js';

/**
 * @param {object[]} messages - reconciled session messages (visible in chat)
 * @param {{ sessionPath?: string }} [opts]
 * @returns {{ id: string; label: string; detail?: string }[]}
 */
export function collectRunningTools(messages, opts = {}) {
  const out = [];
  if (!Array.isArray(messages)) return out;

  for (const msg of messages) {
    if (msg.type !== 'tool_call') continue;
    if (!isRunningToolCallView(msg)) continue;
    const { label, detail } = runningToolDisplay(
      { name: msg.name, kind: msg.kind, input: msg.args ?? {} },
      opts
    );
    out.push({ id: toolCallViewId(msg), label, detail });
  }

  return out;
}

/** Typed tool_call row pinned to the dock while running: Bash, RunTask, or AwaitDetachedTask. */
function isPinnableRunningToolCallView(msg) {
  if (!isRunningToolCallView(msg)) return false;
  if (msg.kind === 'bash' || msg.name === 'Bash' || isBashToolName(msg.name)) return true;
  if (msg.kind === 'mcp') {
    const tool =
      msg.args?.tool ??
      msg.args?.toolName ??
      String(msg.name || '').replace(/^mcp__baguette__/, '');
    return tool === 'RunTask' || tool === 'AwaitDetachedTask';
  }
  return false;
}

/**
 * Running Bash/shell, RunTask, and AwaitDetachedTask blocks pinned above the composer until done.
 * @param {{ sessionPath?: string; sessionTurnActive?: boolean }} [opts]
 * @returns {{ id: string; message: object; startedAt: string | null }[]}
 */
export function collectRunningBashToolsForDock(messages, _chatDisplayItems, opts = {}) {
  const out = [];
  if (!Array.isArray(messages)) return out;
  if (opts.sessionTurnActive === false) return out;

  const turnStart = findLastTurnStartIndex(messages);
  const turnMessages = messages.slice(turnStart);

  for (const msg of turnMessages) {
    if (msg.type !== 'tool_call') continue;
    if (!isPinnableRunningToolCallView(msg)) continue;
    out.push({
      id: toolCallViewId(msg),
      message: msg,
      startedAt: msg.tool_started_at ?? msg.created_at ?? null,
    });
  }

  return out;
}

/** @deprecated alias for tests — use collectRunningBashToolsForDock */
export function collectRunningToolsForBottomBar(messages, chatDisplayItems, opts = {}) {
  return collectRunningBashToolsForDock(messages, chatDisplayItems, opts);
}

export function runningBashToolIds(dockItems) {
  return new Set((dockItems ?? []).map((item) => item.id));
}

/**
 * Hide a pinned running Bash / RunTask / AwaitDetachedTask tool_call row from the flow while it
 * shows in the dock.
 * @param {object} msg - parsed ChatMessageView
 * @param {Set<string>} pinnedIds
 */
export function shouldHidePinnedToolCallInFlow(msg, pinnedIds) {
  if (!pinnedIds?.size || msg?.type !== 'tool_call') return false;
  const id = toolCallViewId(msg);
  if (!pinnedIds.has(id)) return false;
  if (isPinnableRunningToolCallView(msg)) return true;
  return isInteractiveDockToolCall(msg);
}

/** @deprecated use shouldHidePinnedToolCallInFlow — kept for tests */
export function shouldHideRunningToolCallInFlow(msg, pinnedIds) {
  return shouldHidePinnedToolCallInFlow(msg, pinnedIds);
}
