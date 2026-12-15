import { Shield } from 'lucide-react';

/**
 * Shared repository restriction picker ("All linked repositories" vs "Selected repositories")
 * used by per-app Slack and Telegram settings cards.
 */
export default function ConnectedReposPicker({
  radioName,
  mode,
  onModeChange,
  selectedRepoIds,
  onToggleRepoId,
  repos = [],
  title = 'Connected repositories',
  description,
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-sm font-medium text-secondary">
        <Shield className="w-3.5 h-3.5 text-faint" />
        <span>{title}</span>
      </div>
      {description ? <p className="text-xs text-faint">{description}</p> : null}
      <div className="flex flex-wrap gap-4 pt-0.5">
        <label className="inline-flex items-center gap-2 text-sm text-secondary cursor-pointer">
          <input
            type="radio"
            name={radioName}
            value="all"
            checked={mode === 'all'}
            onChange={() => onModeChange('all')}
            className="accent-brand"
          />
          All linked repositories
        </label>
        <label className="inline-flex items-center gap-2 text-sm text-secondary cursor-pointer">
          <input
            type="radio"
            name={radioName}
            value="selected"
            checked={mode === 'selected'}
            onChange={() => onModeChange('selected')}
            className="accent-brand"
          />
          Selected repositories
        </label>
      </div>

      {mode === 'selected' ? (
        <div className="mt-2 rounded-md border border-line bg-page p-2.5 space-y-1.5 max-h-48 overflow-y-auto">
          {repos.length === 0 ? (
            <p className="text-xs text-faint">
              No linked repositories yet. Add repositories under Settings → Repositories.
            </p>
          ) : (
            repos.map((repo) => {
              const checked = selectedRepoIds.includes(repo.id);
              return (
                <label
                  key={repo.id}
                  className="flex items-center gap-2 rounded px-2 py-1 text-xs text-secondary hover:bg-control cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggleRepoId(repo.id)}
                    className="accent-brand"
                  />
                  <span className="font-mono truncate">{repo.full_name}</span>
                </label>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}
