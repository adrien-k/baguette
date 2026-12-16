import { useId } from 'react';
import { HelpCircle } from 'lucide-react';
import LoopScheduleFields from '../LoopScheduleFields.jsx';
import Toggle from '../Toggle.jsx';
import Tooltip from '../Tooltip.jsx';
import TextInput from '../TextInput.jsx';
import { INPUT_CLASS } from '../../utils/ui.js';
import { PRIMARY_BUTTON_SIZED } from '../../utils/buttonStyles.js';

function loopSaveButtonLabel(loading, editing) {
  if (loading) return editing ? 'Saving…' : 'Creating…';
  return editing ? 'Save' : 'Create';
}

function LoopLabelField({ loopName, setLoopName }) {
  const loopLabelId = useId();
  return (
    <div>
      <label htmlFor={loopLabelId} className="block text-sm font-medium text-secondary mb-1">
        Loop label <span className="text-faint font-normal">(optional)</span>
      </label>
      <TextInput
        id={loopLabelId}
        type="text"
        value={loopName}
        onChange={(e) => setLoopName(e.target.value)}
        placeholder="Nightly dependency check"
        className="focus:border-transparent"
      />
    </div>
  );
}

function LoopScheduleControl({ schedule, onChange, disabled }) {
  return <LoopScheduleFields schedule={schedule} onChange={onChange} disabled={disabled} />;
}

function LoopToggleGroup({
  loopEnabled,
  setLoopEnabled,
  loopReadOnly,
  singleSession,
  setSingleSession,
  isGlobal,
  newBranch,
  setNewBranchFromUser,
}) {
  return (
    <>
      <div className="flex items-center gap-2">
        <Toggle
          checked={loopEnabled}
          onChange={setLoopEnabled}
          disabled={loopReadOnly}
          label="Enabled"
          className="gap-2"
        />
        <Tooltip
          content={
            <span className="block max-w-xs whitespace-normal leading-relaxed">
              On: the loop runs on its configured schedule and can be triggered with Run now.
              <br />
              Off: the loop is paused and will not run automatically or via Run now.
            </span>
          }
        >
          <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
        </Tooltip>
      </div>

      <div className="flex items-center gap-2">
        <Toggle
          checked={singleSession}
          onChange={setSingleSession}
          disabled={loopReadOnly}
          label="Single session"
          className="gap-2"
        />
        <Tooltip
          content={
            <span className="block max-w-xs whitespace-normal leading-relaxed">
              On: every run continues in the same session, on one worktree and branch.
              <br />
              Off: each run starts a fresh session on its own branch.
            </span>
          }
        >
          <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
        </Tooltip>
      </div>

      <div className="flex items-center gap-2">
        <Toggle
          checked={!isGlobal && newBranch}
          onChange={setNewBranchFromUser}
          disabled={isGlobal}
          label="Create new branch"
          title={isGlobal ? 'Global loops have no repository or branch' : undefined}
          className="gap-2"
        />
        <Tooltip
          content={
            <span className="block max-w-xs whitespace-normal leading-relaxed">
              On: runs branch out of the selected branch, which creates a new PR.
              <br />
              Off: runs work directly on the selected branch.
            </span>
          }
        >
          <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
        </Tooltip>
      </div>
    </>
  );
}

function LoopSingleSessionPanel({
  singleSession,
  initialMessage,
  setInitialMessage,
  loopReadOnly,
  clearContext,
  setClearContext,
  includeLastLoopMessage,
  setIncludeLastLoopMessage,
}) {
  const initialMessageId = useId();
  if (!singleSession) return null;
  return (
    <div className="rounded-lg border border-strong bg-inset/40 p-3 sm:p-4 space-y-4">
      <div className="text-sm font-medium text-heading">Single session options</div>
      <div>
        <label htmlFor={initialMessageId} className="block text-sm font-medium text-secondary mb-1">
          Initial message{' '}
          <span className="text-faint font-normal">
            (optional — sent before the recurring prompt only on new sessions)
          </span>
        </label>
        <textarea
          id={initialMessageId}
          rows={3}
          value={initialMessage}
          onChange={(e) => setInitialMessage(e.target.value)}
          disabled={loopReadOnly}
          placeholder="Instructions sent before the recurring prompt when starting a new session…"
          className={`${INPUT_CLASS} resize-y`}
        />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="flex items-center gap-2">
          <Toggle
            checked={clearContext}
            onChange={(next) => {
              setClearContext(next);
              if (!next) setIncludeLastLoopMessage(false);
            }}
            disabled={loopReadOnly}
            label="Clear context"
            className="gap-2"
          />
          <Tooltip
            content={
              <span className="block max-w-xs whitespace-normal leading-relaxed">
                On: each run clears the agent SDK context, then sends the recurring prompt.
                <br />
                Off: the run keeps the existing conversation, compacted first when the SDK supports
                it.
              </span>
            }
          >
            <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
          </Tooltip>
        </div>
        <div className="flex items-center gap-2">
          {!clearContext ? (
            <Tooltip
              wrap
              content={
                <span className="block max-w-xs whitespace-normal leading-relaxed">
                  Turn on Clear context first. Carrying the last assistant message only applies when
                  each run clears SDK context.
                </span>
              }
              className="inline-flex items-center"
            >
              <Toggle
                checked={includeLastLoopMessage}
                onChange={setIncludeLastLoopMessage}
                disabled
                label="Include last loop message"
                className="gap-2"
              />
            </Tooltip>
          ) : (
            <Toggle
              checked={includeLastLoopMessage}
              onChange={setIncludeLastLoopMessage}
              disabled={loopReadOnly}
              label="Include last loop message"
              className="gap-2"
            />
          )}
          <Tooltip
            content={
              <span className="block max-w-xs whitespace-normal leading-relaxed">
                On: after clearing context, the previous assistant message is carried into the next
                turn (shown as a placeholder in chat).
                <br />
                Off: only the recurring prompt is sent.
              </span>
            }
          >
            <HelpCircle className="w-3.5 h-3.5 text-faint hover:text-fg-muted transition-colors" />
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

function LoopSaveBar({ canSubmit, onSave, loading, editing }) {
  return (
    <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
      <button type="button" disabled={!canSubmit} onClick={onSave} className={PRIMARY_BUTTON_SIZED}>
        {loopSaveButtonLabel(loading, editing)}
      </button>
    </div>
  );
}

/** Loop label, schedule, settings, and save controls. `part` picks which block to render. */
export default function LoopFormControls(props) {
  if (props.part === 'label') return <LoopLabelField {...props} />;
  if (props.part === 'schedule') return <LoopScheduleControl {...props} />;
  if (props.part === 'toggles') return <LoopToggleGroup {...props} />;
  if (props.part === 'singleSession') return <LoopSingleSessionPanel {...props} />;
  if (props.part === 'save') return <LoopSaveBar {...props} />;
  return null;
}
