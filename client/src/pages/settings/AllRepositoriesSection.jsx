import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toastError } from '../../utils/toastError.jsx';
import { repoKeys } from '../../queries/keys.js';
import { reposService } from '../../feathers.js';
import { SettingsSection, SettingsTabHeader } from '../../components/SettingsSection.jsx';
import { ConfigListItem } from '../../components/ConfigList.jsx';
import { ConfigRemoveButton } from '../../components/ConfigActionButtons.jsx';
import ConfirmModal from '../../components/ConfirmModal.jsx';
import { BANNER_WARN, TEXT_MUTED, TEXT_PRIMARY } from '../../utils/ui.js';
import { repoAccessModeLabel, repoDisplayName } from '../../utils/repoDisplayName.js';
import GroupedRepositoriesList from '../../components/GroupedRepositoriesList.jsx';

export function AllRepositoriesSection() {
  const [deletingId, setDeletingId] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);

  const reposQuery = useQuery({
    queryKey: repoKeys.allRegistered(),
    queryFn: () => reposService.findAll({}),
  });
  const repos = Array.isArray(reposQuery.data) ? reposQuery.data : [];
  const load = reposQuery.refetch;

  useEffect(() => {
    if (!reposQuery.error) return;
    toastError('Failed to load repositories', reposQuery.error);
  }, [reposQuery.error]);

  const handleDeleteConfirm = async () => {
    if (!confirmDelete) return;
    setDeletingId(confirmDelete.id);
    try {
      await reposService.remove(confirmDelete.id);
      setConfirmDelete(null);
      load();
    } catch (err) {
      toastError('Failed to delete repository', err);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div>
      <SettingsTabHeader title="Repositories">
        Repositories registered on this instance. Deleting one removes all sessions, worktrees, and
        the clone for every user.
      </SettingsTabHeader>
      <SettingsSection
        title="All repositories"
        description="Who linked each repository, how many sessions it has, and whether the clone is on disk."
      >
        <GroupedRepositoriesList
          repos={repos}
          emptyMessage="No repositories registered"
          renderRepo={(r) => (
            <ConfigListItem
              key={r.id}
              actions={
                <ConfigRemoveButton
                  onClick={() => setConfirmDelete(r)}
                  disabled={deletingId !== null}
                >
                  Delete
                </ConfigRemoveButton>
              }
            >
              <div className="flex items-center gap-2">
                <code className="text-sm text-fg font-medium">{repoDisplayName(r.full_name)}</code>
                <span className="text-xs bg-control-hover text-secondary px-1.5 py-0.5 rounded font-mono">
                  {repoAccessModeLabel(r)}
                </span>
              </div>
              {r.full_name.startsWith('/') ? (
                <div className="text-xs text-faint mt-0.5 font-mono truncate">{r.full_name}</div>
              ) : null}
              <div className="text-xs text-faint mt-0.5">
                {r.session_count} session(s) · {r.exists_on_fs ? 'On disk' : 'Not on disk'}
              </div>
              <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                {(r.users ?? []).length === 0 ? (
                  <span className="text-xs text-faint">No linked users</span>
                ) : (
                  (r.users ?? []).map((u) => (
                    <span
                      key={u.id}
                      className="inline-flex items-center gap-1 text-xs text-faint min-w-0"
                    >
                      {u.avatar_url ? (
                        <img src={u.avatar_url} alt="" className="w-4 h-4 rounded-full shrink-0" />
                      ) : null}
                      <span className="truncate">{u.username}</span>
                    </span>
                  ))
                )}
              </div>
            </ConfigListItem>
          )}
        />

        {confirmDelete && (
          <ConfirmModal
            title="Delete repository?"
            confirmLabel={deletingId !== null ? 'Deleting…' : 'Delete repository'}
            variant="danger"
            loading={deletingId !== null}
            onConfirm={handleDeleteConfirm}
            onCancel={() => setConfirmDelete(null)}
          >
            <p className={`${TEXT_MUTED} text-sm mb-4`}>
              <strong className={TEXT_PRIMARY}>{confirmDelete.full_name}</strong> and all its data
              will be permanently removed for all users.
            </p>
            <div className={`${BANNER_WARN} rounded-lg px-3 py-2 text-sm text-warning`}>
              This will delete all sessions linked to this repo, their worktrees, and the main
              clone. This cannot be undone.
            </div>
          </ConfirmModal>
        )}
      </SettingsSection>
    </div>
  );
}
