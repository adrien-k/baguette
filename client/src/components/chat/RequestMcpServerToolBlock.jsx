import { useState } from 'react';
import { Server } from 'lucide-react';
import { sessionsService } from '../../feathers.js';
import { parseMcpJsonResult } from '../../utils/parseMcpJsonResult.ts';
import { toastError } from '../../utils/toastError.jsx';
import { NEUTRAL_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../../utils/buttonStyles.js';

function textValue(value) {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function pick(result, args, key) {
  if (result && result[key] != null && result[key] !== '') return result[key];
  if (args && args[key] != null && args[key] !== '') return args[key];
  return null;
}

function DetailRow({ label, value }) {
  if (value == null || value === '') return null;
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-0.5 min-w-0">
      <span className="text-faint">{label}</span>
      <span className="text-fg break-words min-w-0 font-mono">{value}</span>
    </div>
  );
}

/**
 * Card for `RequestMcpServer`: the server to attach, plus approve / reject
 * while the user still has to decide.
 */
export default function RequestMcpServerToolBlock({
  args = {},
  result,
  isError = false,
  sessionId = null,
}) {
  const mcpResult = parseMcpJsonResult(result);
  const running = result == null;
  const requestId = textValue(mcpResult?.request_id);
  const persistedOutcome = textValue(mcpResult?.approval_outcome);
  const [localOutcome, setLocalOutcome] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const outcome = persistedOutcome || localOutcome;

  const alreadyAttached = mcpResult?.already_attached === true;
  const approvalRequested = mcpResult?.approval_requested === true && outcome == null;
  const attaching = outcome === 'attaching' || submitting;
  const approved = outcome === 'approved' || alreadyAttached;
  const rejected = outcome === 'rejected';
  const failed = isError || mcpResult?.ok === false || outcome === 'failed';

  const name = textValue(pick(mcpResult, args, 'name'));
  const url = textValue(pick(mcpResult, args, 'url'));
  const transport = textValue(pick(mcpResult, args, 'transport'));
  const description = textValue(pick(mcpResult, args, 'description'));
  const reason = textValue(pick(mcpResult, args, 'reason'));
  const piNote = textValue(mcpResult?.pi_note);
  const errorMessage =
    (outcome === 'failed' && textValue(mcpResult?.error)) ||
    (mcpResult?.ok === false && textValue(mcpResult?.error)) ||
    (isError && result != null ? String(result).slice(0, 300) : null);

  const canDecide = approvalRequested && !attaching && sessionId != null && requestId != null;

  const decide = async (decision) => {
    if (!canDecide) return;
    setSubmitting(true);
    setLocalOutcome('attaching');
    try {
      const response = await sessionsService.respondRequestMcpServerApproval({
        id: sessionId,
        request_id: requestId,
        decision,
      });
      const reported = response?.approval_outcome;
      if (
        reported === 'approved' ||
        reported === 'rejected' ||
        reported === 'failed' ||
        reported === 'attaching'
      ) {
        setLocalOutcome(reported);
        return;
      }
      if (decision === 'approve') {
        setLocalOutcome('approved');
        return;
      }
      setLocalOutcome('rejected');
    } catch (err) {
      setLocalOutcome('failed');
      toastError('Failed to update MCP server approval', err);
    } finally {
      setSubmitting(false);
    }
  };

  let statusLabel = null;
  if (failed) statusLabel = 'error';
  else if (rejected) statusLabel = 'rejected';
  else if (approved) statusLabel = 'attached';
  else if (attaching) statusLabel = 'attaching';
  else if (approvalRequested || (running && sessionId != null)) statusLabel = 'approval requested';

  return (
    <div
      className={`bg-inset/50 rounded-lg border overflow-hidden ${
        failed ? 'border-danger/60' : 'border-info/50'
      }`}
    >
      <div className="flex items-center gap-2 px-3 sm:px-4 py-2 min-w-0">
        <Server className="w-3.5 h-3.5 text-accent shrink-0" />
        <span className="text-accent text-xs font-mono shrink-0">RequestMcpServer</span>
        {statusLabel === 'error' && (
          <span className="shrink-0 text-danger text-xs font-medium bg-soft-danger px-1.5 py-0.5 rounded">
            error
          </span>
        )}
        {statusLabel === 'rejected' && (
          <span className="shrink-0 text-faint text-xs font-medium bg-control border border-strong px-1.5 py-0.5 rounded">
            rejected
          </span>
        )}
        {statusLabel === 'attached' && (
          <span className="shrink-0 text-faint text-xs font-medium bg-control px-1.5 py-0.5 rounded">
            attached
          </span>
        )}
        {statusLabel === 'approval requested' && (
          <span className="shrink-0 text-warning text-xs font-medium bg-warning/15 border border-warning/35 px-1.5 py-0.5 rounded">
            approval requested
          </span>
        )}
        {(running || statusLabel === 'attaching') && (
          <div className="w-3.5 h-3.5 border border-strong border-t-zinc-400 rounded-full animate-spin shrink-0" />
        )}
      </div>
      <div className="px-3 sm:px-4 py-3 border-t border-line text-xs space-y-1.5">
        <DetailRow label="Server" value={name} />
        <DetailRow label="URL" value={url} />
        <DetailRow label="Transport" value={transport} />
        {description ? (
          <div className="pt-1 space-y-1">
            <div className="text-faint">Description</div>
            <p className="text-fg whitespace-pre-wrap break-words">{description}</p>
          </div>
        ) : null}
        {reason ? (
          <div className="pt-1 space-y-1">
            <div className="text-faint">Reason</div>
            <p className="text-fg whitespace-pre-wrap break-words">{reason}</p>
          </div>
        ) : null}
        {alreadyAttached ? (
          <p className="text-fg pt-1">This server is already attached to the session.</p>
        ) : null}
        {approved && !alreadyAttached ? (
          <p className="text-fg pt-1">Approved. It attaches on the next turn.</p>
        ) : null}
        {piNote ? <p className="text-faint leading-snug pt-1">{piNote}</p> : null}
        {canDecide ? (
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              onClick={() => decide('approve')}
            >
              Approve
            </button>
            <button type="button" className={NEUTRAL_BUTTON_CLASS} onClick={() => decide('reject')}>
              Reject
            </button>
          </div>
        ) : null}
        {errorMessage ? <p className="text-danger leading-snug pt-1">{errorMessage}</p> : null}
      </div>
    </div>
  );
}
