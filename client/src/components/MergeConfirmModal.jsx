import { useState } from 'react';
import { AlertCircle } from 'lucide-react';
import Modal, { ModalActions, ModalHeader } from './Modal.jsx';
import ConfirmModal from './ConfirmModal.jsx';
import UnpushedCommitsWarning from './UnpushedCommitsWarning.jsx';
import { GHOST_BUTTON_CLASS } from '../utils/buttonStyles.js';
import { TEXT_ACCENT, TEXT_DANGER, TEXT_FAINT, TEXT_MUTED, TEXT_SECONDARY } from '../utils/ui.js';

export default function MergeConfirmModal({
  prNumber,
  baseBranch,
  localMerge = false,
  commitsToPush = 0,
  onConfirm,
  onCancel,
  loading,
  error,
  onFixConflicts,
}) {
  const [archiveSession, setArchiveSession] = useState(true);
  const hasUnpushed = !localMerge && commitsToPush > 0;

  const handleConfirm = () => {
    onConfirm({ archive: archiveSession });
  };

  const title = localMerge ? 'Merge into base branch' : 'Merge Pull Request';
  let confirmLabel = 'Merge';
  if (hasUnpushed) confirmLabel = 'Merge anyway';

  if (error) {
    return (
      <Modal onClose={onCancel} disabled={loading}>
        <ModalHeader title={title} onClose={onCancel} disabled={loading} />
        <div className="mb-4">
          <div className={`flex items-start gap-2 ${TEXT_DANGER} text-sm mb-3`}>
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
          {onFixConflicts && (
            <button
              type="button"
              onClick={onFixConflicts}
              className="w-full px-3 py-2 text-xs text-left text-secondary hover:text-fg bg-control hover:bg-control-hover border border-strong rounded-lg transition-colors"
            >
              Ask the agent to fix merge conflicts
            </button>
          )}
        </div>
        <ModalActions>
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className={GHOST_BUTTON_CLASS}
          >
            Close
          </button>
        </ModalActions>
      </Modal>
    );
  }

  return (
    <ConfirmModal
      title={title}
      confirmLabel={confirmLabel}
      variant="ok"
      loading={loading}
      onConfirm={handleConfirm}
      onCancel={onCancel}
    >
      {!localMerge && (
        <UnpushedCommitsWarning
          commitsToPush={commitsToPush}
          consequence="The pull request will not include those commits until you push. Merging now may leave work off the branch that gets merged."
          hint="Push from the session header or ask the agent to push before merging if these changes should be part of the PR."
        />
      )}
      <p className={`${TEXT_MUTED} text-sm mb-1`}>
        {localMerge ? (
          <>
            Merge this session&apos;s branch into{' '}
            <span className={`${TEXT_ACCENT} font-medium`}>{baseBranch || 'the base branch'}</span>?
          </>
        ) : (
          <>
            Merge PR <span className={`${TEXT_ACCENT} font-medium`}>#{prNumber}</span> into the base
            branch?
          </>
        )}
      </p>
      <p className={`${TEXT_FAINT} text-xs mb-4`}>
        {localMerge
          ? 'This merges your session commits into the base branch in the local repository.'
          : 'This will squash and merge the changes. This action cannot be undone.'}
      </p>
      <label className="flex items-start gap-2.5 mb-0 cursor-pointer group">
        <input
          type="checkbox"
          checked={archiveSession}
          onChange={(e) => setArchiveSession(e.target.checked)}
          disabled={loading}
          className="mt-0.5 rounded border-strong bg-control text-ok focus:ring-ok/50"
        />
        <span className={`text-sm ${TEXT_SECONDARY} group-hover:text-heading`}>
          Archive this session after merging
        </span>
      </label>
    </ConfirmModal>
  );
}
