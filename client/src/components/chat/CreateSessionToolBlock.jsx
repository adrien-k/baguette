import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { sessionsService } from '../../feathers.js';
import { parseMcpJsonResult } from '../../utils/parseMcpJsonResult.ts';
import { toastError } from '../../utils/toastError.jsx';
import { NEUTRAL_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../../utils/buttonStyles.js';

function textValue(value) {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function yesNo(value) {
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  return null;
}

function formatModelParams(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value));
    } catch {
      return value;
    }
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function pick(result, args, key) {
  if (result && result[key] != null && result[key] !== '') return result[key];
  if (args && args[key] != null && args[key] !== '') return args[key];
  return null;
}

function DetailRow({ label, value, emphasize = false }) {
  if (value == null || value === '') return null;
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-0.5 min-w-0">
      <span className="text-faint">{label}</span>
      <span className={`text-fg break-words min-w-0 ${emphasize ? 'font-semibold' : 'font-mono'}`}>
        {value}
      </span>
    </div>
  );
}

/**
 * Card for `CreateSession`: every field the agent asked for, including the
 * resolved model, plus approve / reject while the user still has to decide.
 */
export default function CreateSessionToolBlock({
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

  const approvalRequested = mcpResult?.approval_requested === true && outcome == null;
  const creating = outcome === 'creating' || submitting;
  const created = outcome === 'created';
  const canceled = outcome === 'canceled';
  const failed = isError || mcpResult?.ok === false || outcome === 'failed';

  const isGlobal = pick(mcpResult, args, 'is_global') === true;
  const resolvedModel = textValue(pick(mcpResult, args, 'model'));
  let model = resolvedModel;
  if (!model && running) model = 'Resolving…';
  const modelParams = formatModelParams(pick(mcpResult, args, 'model_params'));
  const agentSdk = textValue(pick(mcpResult, args, 'agent_sdk'));
  const agentConfigId = textValue(pick(mcpResult, args, 'agent_config_id'));
  const presetId = textValue(pick(mcpResult, args, 'preset_model_id'));
  const repoName = textValue(pick(mcpResult, args, 'repo_full_name'));
  const repoId = textValue(pick(mcpResult, args, 'repo_id'));
  const baseBranch = textValue(pick(mcpResult, args, 'base_branch'));
  const branchName = textValue(pick(mcpResult, args, 'branch_name'));
  const prompt = textValue(pick(mcpResult, args, 'initial_prompt'));
  const plugins = pick(mcpResult, args, 'plugins');
  const pluginList = Array.isArray(plugins) && plugins.length ? plugins.join(', ') : null;
  const sessionPath = textValue(mcpResult?.session_path) || textValue(mcpResult?.sessionPath);
  const createdSessionId = mcpResult?.session_id ?? mcpResult?.sessionId ?? null;

  const repoLabel = [repoName, repoId ? `id ${repoId}` : null].filter(Boolean).join(' · ');
  const errorMessage =
    (outcome === 'failed' && textValue(mcpResult?.error)) ||
    (mcpResult?.ok === false && textValue(mcpResult?.error)) ||
    (isError && result != null ? String(result).slice(0, 300) : null);

  const canDecide = approvalRequested && !creating && sessionId != null && requestId != null;

  const decide = async (decision) => {
    if (!canDecide) return;
    setSubmitting(true);
    setLocalOutcome('creating');
    try {
      const response = await sessionsService.respondCreateSessionApproval({
        id: sessionId,
        request_id: requestId,
        decision,
      });
      const reported = response?.approval_outcome;
      if (
        reported === 'created' ||
        reported === 'canceled' ||
        reported === 'failed' ||
        reported === 'creating'
      ) {
        setLocalOutcome(reported);
        return;
      }
      if (decision === 'approve') {
        setLocalOutcome('created');
        return;
      }
      setLocalOutcome('canceled');
    } catch (err) {
      setLocalOutcome('failed');
      toastError('Failed to update session approval', err);
    } finally {
      setSubmitting(false);
    }
  };

  let statusLabel = null;
  if (failed) statusLabel = 'error';
  else if (canceled) statusLabel = 'rejected';
  else if (created) statusLabel = 'created';
  else if (creating) statusLabel = 'creating';
  else if (approvalRequested || (running && sessionId != null)) statusLabel = 'approval requested';

  return (
    <div
      className={`bg-inset/50 rounded-lg border overflow-hidden ${
        failed ? 'border-danger/60' : 'border-info/50'
      }`}
    >
      <div className="flex items-center gap-2 px-3 sm:px-4 py-2 min-w-0">
        <Plus className="w-3.5 h-3.5 text-accent shrink-0" />
        <span className="text-accent text-xs font-mono shrink-0">CreateSession</span>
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
        {statusLabel === 'created' && (
          <span className="shrink-0 text-faint text-xs font-medium bg-control px-1.5 py-0.5 rounded">
            created
          </span>
        )}
        {statusLabel === 'approval requested' && (
          <span className="shrink-0 text-warning text-xs font-medium bg-warning/15 border border-warning/35 px-1.5 py-0.5 rounded">
            approval requested
          </span>
        )}
        {(running || statusLabel === 'creating') && (
          <div className="w-3.5 h-3.5 border border-strong border-t-zinc-400 rounded-full animate-spin shrink-0" />
        )}
      </div>
      <div className="px-3 sm:px-4 py-3 border-t border-line text-xs space-y-1.5">
        <DetailRow label="Kind" value={isGlobal ? 'Global session' : 'Repo session'} />
        <DetailRow label="Model" value={model} emphasize />
        <DetailRow label="Model params" value={modelParams} />
        <DetailRow label="Agent SDK" value={agentSdk} />
        <DetailRow label="Config" value={agentConfigId} />
        <DetailRow label="Preset" value={presetId} />
        {!isGlobal && <DetailRow label="Repository" value={repoLabel || null} />}
        {!isGlobal && <DetailRow label="Base branch" value={baseBranch} />}
        {!isGlobal && (
          <DetailRow label="New branch" value={yesNo(pick(mcpResult, args, 'create_new_branch'))} />
        )}
        {!isGlobal && <DetailRow label="Branch name" value={branchName} />}
        {!isGlobal && (
          <DetailRow label="Auto-push" value={yesNo(pick(mcpResult, args, 'auto_push'))} />
        )}
        <DetailRow label="Shared" value={yesNo(pick(mcpResult, args, 'is_shared'))} />
        <DetailRow label="Notify parent" value={yesNo(pick(mcpResult, args, 'notify_parent'))} />
        <DetailRow label="Plugins" value={pluginList} />
        {prompt ? (
          <div className="pt-1 space-y-1">
            <div className="text-faint">Initial prompt</div>
            <pre className="text-fg whitespace-pre-wrap break-words font-sans max-h-40 overflow-auto">
              {prompt}
            </pre>
          </div>
        ) : null}
        {created && (sessionPath || createdSessionId != null) ? (
          <p className="text-fg pt-1">
            <Link
              to={sessionPath || `/sessions/${createdSessionId}`}
              className="text-accent hover:underline font-mono"
            >
              {sessionPath || `/sessions/${createdSessionId}`}
            </Link>
          </p>
        ) : null}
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
        {approvalRequested && sessionId == null ? (
          <p className="text-faint leading-snug pt-1">
            Waiting for the user to approve this session.
          </p>
        ) : null}
        {errorMessage ? <p className="text-danger leading-snug pt-1">{errorMessage}</p> : null}
      </div>
    </div>
  );
}
