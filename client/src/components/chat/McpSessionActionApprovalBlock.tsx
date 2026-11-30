import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PlusCircle, Send } from 'lucide-react';
import { sessionsService } from '../../feathers.js';
import { parseMcpJsonResult, type McpResultData } from '../../utils/parseMcpJsonResult.ts';
import { toastError } from '../../utils/toastError.jsx';
import { NEUTRAL_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../../utils/buttonStyles.js';

type PendingActionData = {
  tool?: string;
  repo_full_name?: string | null;
  base_branch?: string | null;
  is_global?: boolean;
  initial_prompt?: string;
  session_id?: number;
  text?: string;
  send_at?: string | null;
};

type ExecutedResultData = {
  sessionId?: number;
  sessionPath?: string;
  message?: string;
  session_id?: number;
  message_id?: number;
  queued?: boolean;
  scheduled?: boolean;
  send_at?: string;
};

type LocalResolution = {
  outcome: string;
  executed_result: ExecutedResultData | null;
  error: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function firstNonEmptyString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function previewText(value: unknown, maxLen = 180): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function getCardBorderClass({
  failed,
  isError,
  requested,
}: {
  failed: boolean;
  isError: boolean;
  requested: boolean;
}): string {
  if (failed || isError) return 'border-danger/60';
  if (requested) return 'border-warning/50';
  return 'border-info/50';
}

function StatusBadge({
  failed,
  isError,
  requested,
  approved,
  denied,
}: {
  failed: boolean;
  isError: boolean;
  requested: boolean;
  approved: boolean;
  denied: boolean;
}) {
  if (failed || isError) {
    return (
      <span className="shrink-0 text-danger text-xs font-medium bg-soft-danger px-1.5 py-0.5 rounded">
        error
      </span>
    );
  }
  if (denied) {
    return (
      <span className="shrink-0 text-faint text-xs font-medium bg-control border border-strong px-1.5 py-0.5 rounded">
        denied
      </span>
    );
  }
  if (requested) {
    return (
      <span className="shrink-0 text-warning text-xs font-medium bg-warning/15 border border-warning/35 px-1.5 py-0.5 rounded">
        approval requested
      </span>
    );
  }
  if (approved) {
    return (
      <span className="shrink-0 text-success text-xs font-medium bg-success/15 border border-success/35 px-1.5 py-0.5 rounded">
        approved
      </span>
    );
  }
  return null;
}

function CreateSessionDetails({
  args,
  mcpResult,
  pendingAction,
}: {
  args: Record<string, unknown>;
  mcpResult: McpResultData | null;
  pendingAction: PendingActionData | null;
}) {
  const isGlobal = pendingAction?.is_global === true || args.is_global === true;
  const repoName = firstNonEmptyString(pendingAction?.repo_full_name);
  const baseBranch = firstNonEmptyString(pendingAction?.base_branch, args.base_branch, args.branch);
  const summary = firstNonEmptyString(mcpResult?.summary);
  const promptPreview = previewText(pendingAction?.initial_prompt ?? args.initial_prompt);

  let targetText = summary ?? 'Create a new session';
  if (isGlobal) {
    targetText = 'Global session';
  } else if (repoName && baseBranch) {
    targetText = `${repoName} (${baseBranch})`;
  } else if (repoName) {
    targetText = repoName;
  }

  return (
    <div className="space-y-1.5">
      <div className="font-mono text-fg font-medium">{targetText}</div>
      {promptPreview ? (
        <p className="text-fg-muted leading-snug whitespace-pre-wrap break-words">
          {promptPreview}
        </p>
      ) : null}
    </div>
  );
}

function CreateSessionMessageDetails({
  args,
  mcpResult,
  pendingAction,
}: {
  args: Record<string, unknown>;
  mcpResult: McpResultData | null;
  pendingAction: PendingActionData | null;
}) {
  const targetId = mcpResult?.target_session_id ?? pendingAction?.session_id ?? args.session_id;
  const targetLabel = firstNonEmptyString(mcpResult?.target_session_label);
  const sendAt = firstNonEmptyString(pendingAction?.send_at, args.send_at);
  const messagePreview = previewText(pendingAction?.text ?? args.text);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5 font-mono text-fg font-medium">
        <span>{targetId != null ? `Session #${String(targetId)}` : 'Target session'}</span>
        {targetLabel ? (
          <span className="text-faint font-sans font-normal">— {targetLabel}</span>
        ) : null}
        {sendAt ? (
          <span className="text-faint text-[11px] font-sans font-normal">(scheduled)</span>
        ) : null}
      </div>
      {messagePreview ? (
        <p className="text-fg-muted leading-snug whitespace-pre-wrap break-words">
          {messagePreview}
        </p>
      ) : null}
    </div>
  );
}

function ApprovedConfirmation({
  toolName,
  executedResult,
}: {
  toolName: 'CreateSession' | 'CreateSessionMessage' | 'CreateAgentMessage';
  executedResult: ExecutedResultData | null;
}) {
  if (toolName === 'CreateSession') {
    const createdId = executedResult?.sessionId;
    if (createdId != null) {
      return (
        <p className="text-success leading-snug flex items-center gap-2">
          <span>Approved — session created.</span>
          <Link
            to={`/sessions/${createdId}`}
            className="text-accent hover:underline font-medium shrink-0"
          >
            Open session #{createdId}
          </Link>
        </p>
      );
    }
    return <p className="text-success leading-snug">Approved — session created.</p>;
  }

  if (executedResult?.scheduled) {
    return <p className="text-success leading-snug">Approved — message scheduled.</p>;
  }
  if (executedResult?.queued) {
    return <p className="text-success leading-snug">Approved — message queued for next turn.</p>;
  }
  return <p className="text-success leading-snug">Approved — message sent.</p>;
}

/**
 * Inline approval card for repo-session `CreateSession` and `CreateSessionMessage` tool calls.
 * Renders Accept / Deny buttons directly on the chat tool call without opening a modal.
 */
export default function McpSessionActionApprovalBlock({
  toolName,
  args,
  result,
  isError,
  sessionId = null,
}: {
  toolName: 'CreateSession' | 'CreateSessionMessage' | 'CreateAgentMessage';
  args: Record<string, unknown>;
  result?: unknown;
  isError: boolean;
  sessionId?: number | string | null;
}) {
  const mcpResult = parseMcpJsonResult(result);
  const [submitting, setSubmitting] = useState<'accept' | 'deny' | null>(null);
  const [localResolution, setLocalResolution] = useState<LocalResolution | null>(null);

  const persistedOutcome =
    typeof mcpResult?.approval_outcome === 'string' && mcpResult.approval_outcome
      ? mcpResult.approval_outcome
      : null;
  const outcome = persistedOutcome ?? localResolution?.outcome ?? null;
  const requestId = typeof mcpResult?.request_id === 'string' ? mcpResult.request_id : null;
  const approvalRequested = mcpResult?.approval_requested === true && outcome == null;

  const failed = outcome === 'failed' || mcpResult?.ok === false || isError;
  const denied = outcome === 'denied';
  const approved = outcome === 'approved';
  const requested = approvalRequested && !failed && !denied && !approved;

  const pendingAction = asRecord(mcpResult?.pending_action) as PendingActionData | null;
  const executedResult = (asRecord(mcpResult?.executed_result) ??
    localResolution?.executed_result ??
    null) as ExecutedResultData | null;

  let errorMessage: string | null = null;
  if (typeof mcpResult?.error === 'string' && mcpResult.error) {
    errorMessage = mcpResult.error;
  } else if (localResolution?.error) {
    errorMessage = localResolution.error;
  } else if (isError && result != null) {
    errorMessage = String(result).slice(0, 200);
  }

  const canAct = requested && sessionId != null && requestId != null;

  const handleDecision = async (decision: 'accept' | 'deny') => {
    if (!canAct || submitting != null) return;
    setSubmitting(decision);
    try {
      const response = await sessionsService.resolveMcpActionApproval({
        id: Number(sessionId),
        request_id: requestId,
        decision,
      });
      setLocalResolution({
        outcome: response?.outcome ?? (decision === 'accept' ? 'approved' : 'denied'),
        executed_result: (asRecord(response?.result) as ExecutedResultData | null) ?? null,
        error: typeof response?.error === 'string' ? response.error : null,
      });
    } catch (err) {
      const label =
        decision === 'accept' ? `Failed to approve ${toolName}` : `Failed to deny ${toolName}`;
      toastError(label, err);
    } finally {
      setSubmitting(null);
    }
  };

  const Icon = toolName === 'CreateSession' ? PlusCircle : Send;
  const borderClass = getCardBorderClass({ failed, isError, requested });

  return (
    <div className={`bg-inset/50 rounded-lg border overflow-hidden ${borderClass}`}>
      <div className="flex items-center gap-2 px-3 sm:px-4 py-2 min-w-0">
        <Icon className="w-3.5 h-3.5 text-accent shrink-0" />
        <span className="text-accent text-xs font-mono shrink-0">{toolName}</span>
        <StatusBadge
          failed={failed}
          isError={isError}
          requested={requested}
          approved={approved}
          denied={denied}
        />
      </div>
      <div className="px-3 sm:px-4 py-3 border-t border-line text-xs space-y-2.5">
        {toolName === 'CreateSession' ? (
          <CreateSessionDetails args={args} mcpResult={mcpResult} pendingAction={pendingAction} />
        ) : (
          <CreateSessionMessageDetails
            args={args}
            mcpResult={mcpResult}
            pendingAction={pendingAction}
          />
        )}

        {canAct ? (
          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              disabled={submitting != null}
              onClick={() => handleDecision('accept')}
              className={SECONDARY_BUTTON_CLASS}
            >
              {submitting === 'accept' ? 'Accepting…' : 'Accept'}
            </button>
            <button
              type="button"
              disabled={submitting != null}
              onClick={() => handleDecision('deny')}
              className={NEUTRAL_BUTTON_CLASS}
            >
              {submitting === 'deny' ? 'Denying…' : 'Deny'}
            </button>
          </div>
        ) : null}

        {approved ? (
          <ApprovedConfirmation toolName={toolName} executedResult={executedResult} />
        ) : null}
        {denied ? <p className="text-faint leading-snug">Denied by user</p> : null}
        {failed && errorMessage ? <p className="text-danger leading-snug">{errorMessage}</p> : null}
      </div>
    </div>
  );
}
