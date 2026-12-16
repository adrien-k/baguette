import { useState } from 'react';
import ConfirmModal from './ConfirmModal.jsx';
import UnpushedCommitsWarning, { formatCommitsNotOnAnyRemote } from './UnpushedCommitsWarning.jsx';
import { TEXT_SECONDARY } from '../utils/ui.js';

function archiveButtonLabel(loading, hasUnpushed) {
  if (loading) return 'Archiving…';
  if (hasUnpushed) return 'Archive anyway';
  return 'Archive';
}

export default function ArchiveConfirmModal({
  prNumber,
  commitsToPush = 0,
  onConfirm,
  onCancel,
  loading,
}) {
  const hasDraftPr = prNumber != null;
  const [closePr, setClosePr] = useState(true);
  const hasUnpushed = commitsToPush > 0;

  const handleConfirm = () => {
    onConfirm({ closePr: hasDraftPr && closePr });
  };

  return (
    <ConfirmModal
      title="Archive session?"
      confirmLabel={archiveButtonLabel(loading, hasUnpushed)}
      loading={loading}
      onConfirm={handleConfirm}
      onCancel={onCancel}
    >
      <UnpushedCommitsWarning
        commitsToPush={commitsToPush}
        commitLabel={formatCommitsNotOnAnyRemote(commitsToPush)}
        consequence="Archiving removes the worktree and those commits will only exist locally until you push from another clone."
        hint="Push from the session header or ask the agent to push before archiving if you still need these changes on GitHub."
      />

      {hasDraftPr && (
        <label className="flex items-start gap-2.5 mb-4 cursor-pointer group">
          <input
            type="checkbox"
            checked={closePr}
            onChange={(e) => setClosePr(e.target.checked)}
            disabled={loading}
            className="mt-0.5 rounded border-strong bg-control text-brand focus:ring-brand/50"
          />
          <span className={`text-sm ${TEXT_SECONDARY} group-hover:text-heading`}>
            Close draft pull request #{prNumber}
          </span>
        </label>
      )}
    </ConfirmModal>
  );
}
