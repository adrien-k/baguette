import { ArrowUpRight, Bot, Loader2 } from 'lucide-react';
import type { McpMessageSender } from '@baguette/shared/message-types.ts';
import { parseMcpJsonResult } from '../../utils/parseMcpJsonResult.ts';
import CollapsibleMarkdown from './CollapsibleMarkdown.tsx';
import CopyButton from './CopyButton.tsx';
import McpAgentSourceSubtitle from './McpAgentSourceSubtitle.tsx';

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function formatToolError(
  isError: boolean,
  result: unknown,
  mcpResult: Record<string, unknown> | null
): string | null {
  if (mcpResult?.ok === false) {
    const msg = nonEmptyString(mcpResult.error);
    if (msg) return msg;
  }
  if (!isError || result == null) return null;
  return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
}

/**
 * Outgoing cross-session / cross-agent message sent via `CreateAgentMessage`.
 * Mirrors `McpAgentBlock` with an outgoing arrow icon and a `To` link to the
 * target session and agent.
 */
export default function CreateAgentMessageBlock({
  args = {},
  result,
  isError = false,
  sessionId: currentSessionIdProp = null,
}: {
  args?: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  sessionId?: number | string | null;
}) {
  const mcpResult = parseMcpJsonResult(result);
  const isRunning = result == null;
  const failed = Boolean(isError || mcpResult?.ok === false);

  const text = typeof args.text === 'string' ? args.text : '';
  const sessionId = positiveInt(mcpResult?.session_id) ?? positiveInt(args.session_id);
  const sessionLabel =
    nonEmptyString(mcpResult?.session_label) ?? (sessionId != null ? `Session ${sessionId}` : null);
  const isGlobal = mcpResult?.is_global === true;
  const repoId = positiveInt(mcpResult?.repo_id);
  const agentId = positiveInt(mcpResult?.agent_id) ?? positiveInt(args.agent_id);
  const agentRef = positiveInt(mcpResult?.agent_ref) ?? positiveInt(args.agent_ref);
  const agentName =
    nonEmptyString(mcpResult?.agent_name) ?? (agentRef != null ? `Agent #${agentRef}` : null);

  const targetSender: McpMessageSender | null =
    sessionId != null && sessionLabel
      ? {
          kind: 'session',
          session_id: sessionId,
          session_label: sessionLabel,
          is_global: isGlobal,
          repo_id: repoId,
          ...(agentId != null ? { agent_id: agentId } : {}),
          ...(agentRef != null ? { agent_ref: agentRef } : {}),
          ...(agentName ? { agent_name: agentName } : {}),
        }
      : null;

  const isScheduled = Boolean(mcpResult?.scheduled || args.send_at);
  const isQueued = Boolean(mcpResult?.queued);
  const isSteering = args.force === true;
  const errorMessage = formatToolError(isError, result, mcpResult);

  return (
    <div
      className={`group rounded-lg p-3 sm:p-4 border ${
        failed
          ? 'bg-soft-danger/20 border-danger/60'
          : 'bg-merged/10 dark:bg-merged/25 border-merged/45'
      }`}
    >
      <div className="text-xs text-merged mb-0.5 font-medium flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center gap-0.5 shrink-0 text-merged" aria-hidden>
          <Bot className="w-3.5 h-3.5" />
          <ArrowUpRight className="w-3 h-3" />
        </span>
        <span>MCP Agent</span>
        {isScheduled && (
          <span className="px-1.5 py-0.5 rounded bg-merged/15 text-merged text-[10px] font-medium">
            Scheduled
          </span>
        )}
        {isQueued && (
          <span className="px-1.5 py-0.5 rounded bg-merged/15 text-merged text-[10px] font-medium">
            Queued
          </span>
        )}
        {isSteering && (
          <span className="px-1.5 py-0.5 rounded bg-merged/15 text-merged text-[10px] font-medium">
            Steering
          </span>
        )}
        {failed && (
          <span className="px-1.5 py-0.5 rounded bg-soft-danger text-danger text-[10px] font-medium">
            error
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 shrink-0">
          {isRunning && <Loader2 className="w-3.5 h-3.5 animate-spin text-merged" aria-hidden />}
          {text ? <CopyButton text={text} /> : null}
        </span>
      </div>
      <McpAgentSourceSubtitle
        sender={targetSender}
        prefix="To"
        currentSessionId={currentSessionIdProp != null ? Number(currentSessionIdProp) : null}
        className="pl-7 sm:pl-0 sm:ml-[2.125rem]"
      />
      {text ? <CollapsibleMarkdown hardBreaks>{text}</CollapsibleMarkdown> : null}
      {failed && errorMessage && (
        <pre className="mt-2 whitespace-pre-wrap overflow-auto max-h-40 rounded p-2 text-danger bg-soft-danger/60 text-xs">
          {errorMessage}
        </pre>
      )}
    </div>
  );
}
