import { useMemo } from 'react';
import RepoDropdown, { repoDropdownRepoSections } from '../RepoDropdown.jsx';
import { repoDisplayName } from '../../utils/repoDisplayName.js';
import { usesLatestSessionForDefaultRepo } from '@baguette/shared/default-repository.js';

export const DEFAULT_REPO_MODE_LATEST = 'latest';
export const DEFAULT_REPO_MODE_SPECIFIC = 'specific';

const RADIO_CARD_SELECTED = 'border-brand/50 bg-brand/10';
const RADIO_CARD_IDLE = 'border-line';

function defaultRepoPicker(reposLoading, repos, selectedFullName, handleRepoChange, repoSections) {
  if (reposLoading) return <p className="text-xs text-faint">Loading repositories…</p>;
  if (!repos.length) {
    return <p className="text-xs text-faint">Link a repository below to choose a default.</p>;
  }
  return (
    <RepoDropdown
      value={selectedFullName}
      onChange={handleRepoChange}
      sections={repoSections}
      fullWidth
      matchTriggerWidth
      shrinkableTrigger
      ariaLabel="Default repository"
      selectedDisplay={
        selectedFullName ? { label: repoDisplayName(selectedFullName), icon: null } : undefined
      }
    />
  );
}

export default function DefaultRepositoryPicker({
  defaultRepoId,
  onDefaultRepoIdChange,
  repos,
  reposLoading,
  radioName = 'default-repository-mode',
}) {
  const mode = usesLatestSessionForDefaultRepo(defaultRepoId)
    ? DEFAULT_REPO_MODE_LATEST
    : DEFAULT_REPO_MODE_SPECIFIC;

  const repoSections = useMemo(() => repoDropdownRepoSections(repos), [repos]);

  const selectedFullName = useMemo(() => {
    if (mode !== DEFAULT_REPO_MODE_SPECIFIC || defaultRepoId == null) return '';
    const repo = repos.find((r) => String(r.id) === String(defaultRepoId));
    return repo?.full_name ?? '';
  }, [mode, defaultRepoId, repos]);

  const handleModeChange = (nextMode) => {
    if (nextMode === DEFAULT_REPO_MODE_LATEST) {
      onDefaultRepoIdChange(null);
      return;
    }
    if (defaultRepoId != null) return;
    const first = repos[0];
    onDefaultRepoIdChange(first ? first.id : null);
  };

  const handleRepoChange = (fullName) => {
    const repo = repos.find((r) => r.full_name === fullName);
    onDefaultRepoIdChange(repo?.id ?? null);
  };

  return (
    <div className="space-y-2">
      <label
        className={`flex gap-2 rounded-md border px-3 py-2 cursor-pointer transition-colors ${
          mode === DEFAULT_REPO_MODE_LATEST ? RADIO_CARD_SELECTED : RADIO_CARD_IDLE
        }`}
      >
        <input
          type="radio"
          name={radioName}
          className="mt-0.5"
          checked={mode === DEFAULT_REPO_MODE_LATEST}
          onChange={() => handleModeChange(DEFAULT_REPO_MODE_LATEST)}
        />
        <span className="min-w-0">
          <span className="text-sm font-medium text-heading">Same as latest session</span>
          <span className="block text-[11px] text-faint mt-0.5">
            Pre-fill from the repository on your most recently created session, or Global when that
            session had no repository.
          </span>
        </span>
      </label>
      <div
        className={`rounded-md border px-3 py-2 transition-colors ${
          mode === DEFAULT_REPO_MODE_SPECIFIC ? RADIO_CARD_SELECTED : RADIO_CARD_IDLE
        }`}
      >
        <label className="flex gap-2 cursor-pointer">
          <input
            type="radio"
            name={radioName}
            className="mt-0.5"
            checked={mode === DEFAULT_REPO_MODE_SPECIFIC}
            onChange={() => handleModeChange(DEFAULT_REPO_MODE_SPECIFIC)}
            disabled={!repos.length}
          />
          <span className="min-w-0">
            <span className="text-sm font-medium text-heading">Use a specific repository</span>
            <span className="block text-[11px] text-faint mt-0.5">
              Always pre-select one linked repository when you open All sessions.
            </span>
          </span>
        </label>
        {mode === DEFAULT_REPO_MODE_SPECIFIC ? (
          <div className="mt-3 pl-6 min-w-0">
            {defaultRepoPicker(
              reposLoading,
              repos,
              selectedFullName,
              handleRepoChange,
              repoSections
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
