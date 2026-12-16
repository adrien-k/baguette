import { Link } from 'react-router-dom';
import { Repeat, Trash2 } from 'lucide-react';
import Alert from '../Alert.jsx';

const MODE_TABS = [
  { value: 'session', label: 'Session' },
  { value: 'loop', label: 'Loop' },
];

function modeTabClass(selected) {
  if (selected) return 'border-brand text-fg';
  return 'border-transparent text-faint hover:text-heading';
}

function ClearButton({ onClick, disabled, className }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={className}>
      Clear
    </button>
  );
}

function EditingLoopBanner({ editingLoop, loopReadOnly, onDeleteLoop }) {
  const nameSuffix = editingLoop.name ? (
    <span className="text-faint"> · {editingLoop.name}</span>
  ) : null;
  let sharedBy = null;
  if (loopReadOnly && editingLoop.owner?.username) {
    sharedBy = <span className="text-faint"> · shared by {editingLoop.owner.username}</span>;
  }
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 border-b border-line pb-2 -mt-1">
      <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg">
        <Repeat className="w-4 h-4 shrink-0 text-accent" />
        <span className="truncate">
          Editing loop
          {nameSuffix}
          {sharedBy}
        </span>
      </div>
      {onDeleteLoop && !loopReadOnly && (
        <button
          type="button"
          onClick={onDeleteLoop}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-faint transition-colors hover:bg-control hover:text-danger"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden />
          Delete
        </button>
      )}
    </div>
  );
}

function ModeTabs({ mode, setModeState, showNewFormClear, onClear, loading }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-line -mt-1">
      <div className="flex gap-1 min-w-0" role="tablist" aria-label="Create">
        {MODE_TABS.map((tab) => {
          const selected = mode === tab.value;
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={Boolean(selected)}
              onClick={() => setModeState(tab.value)}
              className={`px-3 py-2 -mb-px text-sm font-medium border-b-2 transition-colors ${modeTabClass(
                selected
              )}`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {showNewFormClear ? (
        <ClearButton
          onClick={onClear}
          disabled={loading}
          className="shrink-0 text-xs text-faint hover:text-secondary disabled:opacity-50 pb-2"
        />
      ) : null}
    </div>
  );
}

/** Clear control, setup alerts, edit banner, and session/loop tabs. */
export default function BuilderFormHeader({
  showNewFormClear,
  showModeTabs,
  loading,
  onClear,
  userSettings,
  configsLoading,
  hasAgentConfig,
  loadingRepos,
  isGlobal,
  repoCount,
  editingLoop,
  loopReadOnly,
  onDeleteLoop,
  mode,
  setModeState,
}) {
  return (
    <>
      {showNewFormClear && !showModeTabs ? (
        <div className="flex justify-end -mt-1">
          <ClearButton
            onClick={onClear}
            disabled={loading}
            className="text-xs text-faint hover:text-secondary disabled:opacity-50"
          />
        </div>
      ) : null}
      {userSettings && !configsLoading && !hasAgentConfig && (
        <Alert variant="alert">
          Add an agent configuration in <Link to="/settings?tab=agent">Settings → Agent</Link> to
          start a session.
        </Alert>
      )}
      {!loadingRepos && !isGlobal && repoCount === 0 && (
        <Alert variant="info">
          Add a repository in <Link to="/settings?tab=repos">Settings → Repositories</Link> to start
          a coding session.
        </Alert>
      )}
      {/* A loop being edited stays a loop, so the tabs give way to a title and a way out. */}
      {editingLoop ? (
        <EditingLoopBanner
          editingLoop={editingLoop}
          loopReadOnly={loopReadOnly}
          onDeleteLoop={onDeleteLoop}
        />
      ) : null}
      {!editingLoop && showModeTabs ? (
        <ModeTabs
          mode={mode}
          setModeState={setModeState}
          showNewFormClear={showNewFormClear}
          onClear={onClear}
          loading={loading}
        />
      ) : null}
    </>
  );
}
