import { useState, useEffect, useCallback } from 'react';
import { LoadingState } from './Spinner.jsx';
import { reposService } from '../feathers.js';
import { toastError } from '../utils/toastError.jsx';
import SearchableSelect from './SearchableSelect/index.jsx';
import { sortRemoteReposForPicker } from '../utils/remoteRepoPickerSort.js';

/** Sends the user to GitHub to install the App or change which repos it can access. */
function installHref() {
  const back = window.location.pathname + window.location.search;
  return `/auth/github/install?redirectTo=${encodeURIComponent(back)}`;
}

function repoVisibilityHint(alreadyAdded, isPrivate) {
  if (alreadyAdded) return 'Already added';
  if (isPrivate) return 'private';
  return null;
}

export default function RepoSearchInput({ value, onSelect, addedNames, trailing }) {
  const [orgs, setOrgs] = useState([]);
  const [selectedOrg, setSelectedOrg] = useState('');
  const [loadingOrgs, setLoadingOrgs] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  const getRepoOptions = useCallback(
    async (query) => {
      try {
        const res = await reposService.findRemote({ org: selectedOrg, query });
        return sortRemoteReposForPicker(res.repos, addedNames);
      } catch (err) {
        toastError('Failed to load repositories', err);
        return [];
      }
    },
    [selectedOrg, addedNames]
  );

  // Accounts come from GitHub App installations — keep the current selection if it is still
  // installed, otherwise fall back to the first account returned.
  const loadOrgs = useCallback(() => {
    setLoadingOrgs(true);
    return reposService
      .findOrgs({})
      .then((list) => {
        setOrgs(list);
        setSelectedOrg((current) =>
          list.some((o) => o.login === current) ? current : (list[0]?.login ?? '')
        );
      })
      .catch((err) => toastError('Failed to load organizations', err))
      .finally(() => setLoadingOrgs(false));
  }, []);

  useEffect(() => {
    loadOrgs();
  }, [loadOrgs]);

  const handleRefresh = async () => {
    await reposService
      .refresh({})
      .catch((err) => toastError('Failed to refresh repositories', err));
    onSelect('');
    setRefreshKey((k) => k + 1);
    setOrgs([]);
    await loadOrgs();
  };

  const noInstallations = !loadingOrgs && orgs.length === 0;

  if (noInstallations) {
    return (
      <div className="flex-1">
        <p className="text-sm text-secondary mb-1">No repositories connected yet</p>
        <p className="text-xs text-faint mb-3 max-w-md leading-relaxed">
          Install the Baguette GitHub App and choose which repositories it can access. You can pick
          a single repository, and change the selection at any time.
        </p>
        <div className="flex items-center gap-3">
          <a
            href={installHref()}
            className="inline-flex items-center gap-2 bg-brand text-on-brand px-3 py-1.5 rounded-lg text-sm font-medium hover:bg-brand-hover transition-colors"
          >
            Install on GitHub
          </a>
          <button
            type="button"
            onClick={handleRefresh}
            className="text-xs text-faint hover:text-secondary transition-colors"
          >
            Already installed? Refresh
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1">
      <div className="flex items-center gap-1.5 mb-2 flex-wrap">
        {loadingOrgs && <LoadingState size="xs" label="Loading…" className="py-0 text-xs" />}
        {!loadingOrgs &&
          orgs.map((org) => (
            <button
              key={org.login}
              type="button"
              onClick={() => setSelectedOrg(org.login)}
              className={`px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${
                selectedOrg === org.login
                  ? 'bg-brand text-on-brand'
                  : 'bg-control text-fg-muted hover:text-fg'
              }`}
            >
              {org.name || org.login}
            </button>
          ))}
      </div>
      <div className="flex flex-col sm:flex-row gap-3 sm:items-start min-w-0">
        <div className="flex-1 min-w-0">
          <SearchableSelect
            key={refreshKey}
            value={value}
            onChange={onSelect}
            getOptions={getRepoOptions}
            asyncRefetchKey={selectedOrg}
            disabled={loadingOrgs}
            placeholder="Search by name (optional)…"
            loadingText="Loading repositories…"
            emptyText="No repositories found"
            getOptionValue={(r) => r.full_name}
            getOptionLabel={(r) => r.full_name}
            isOptionDisabled={(r) => addedNames.has(r.full_name)}
            renderOption={(r) => {
              const alreadyAdded = addedNames.has(r.full_name);
              return (
                <div className="flex items-center justify-between gap-2">
                  <span className={`font-mono truncate ${alreadyAdded ? 'text-faint' : ''}`}>
                    {r.full_name}
                  </span>
                  <span className="text-xs text-faint shrink-0">
                    {repoVisibilityHint(alreadyAdded, r.private)}
                  </span>
                </div>
              );
            }}
            renderSelected={(r) => <span className="font-mono">{r.full_name}</span>}
          />
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loadingOrgs}
            title="Clear cache and reload"
            aria-label="Clear cache and reload"
            className="inline-flex items-center justify-center text-faint hover:text-secondary text-sm leading-none px-1 py-2.5 disabled:opacity-40"
          >
            ↺
          </button>
          {trailing}
        </div>
      </div>
      <p className="text-xs text-faint mt-2 max-w-xl leading-relaxed">
        Lists up to <span className="text-fg-muted">20</span> repos per load. Empty field shows the
        20 most recently updated you granted the App; type a fragment of{' '}
        <span className="font-mono text-fg-muted">owner/repo</span> to filter that list.{' '}
        <a href={installHref()} className="text-accent hover:text-accent">
          Manage repository access ↗
        </a>
      </p>
    </div>
  );
}
