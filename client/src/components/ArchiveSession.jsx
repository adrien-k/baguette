import { useState } from 'react';
import { Archive, Check, Loader2, X } from 'lucide-react';
import { sessionsService } from '../feathers.js';
import { toastError } from '../utils/toastError.jsx';
import { fetchSessionGitStatus } from '../utils/sessionCommitsToPush.js';
import AnchoredMenu from './AnchoredMenu.jsx';
import ArchiveConfirmModal from './ArchiveConfirmModal.jsx';
import { formatCommitsNotOnAnyRemote } from './UnpushedCommitsWarning.jsx';
import { DROPDOWN_PANEL_CLASS } from '../utils/ui.js';

export default function ArchiveSession({ session, onArchive, overlay = false }) {
  const [archiving, setArchiving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [unpushedCount, setUnpushedCount] = useState(0);

  const isProvisioning = session.status === 'provisioning';
  const isArchiving = session.status === 'archiving';
  const blocked = archiving || isArchiving;
  const hasDraftPr = session.pr_status === 'draft' && session.pr_number;

  const performArchive = async ({ closePr = false } = {}) => {
    setArchiving(true);
    try {
      const query = closePr ? { close_pr: true } : {};
      await sessionsService.archive(session.id, { query });
      setPendingConfirm(false);
      setShowConfirmModal(false);
      onArchive?.();
    } catch (err) {
      toastError('Failed to archive session', err);
      setArchiving(false);
    }
  };

  const dismissConfirm = () => {
    if (archiving) return;
    setPendingConfirm(false);
    setUnpushedCount(0);
  };

  const handleOpenChange = (next) => {
    if (next) {
      if (blocked || pendingConfirm) return;
      setPendingConfirm(true);
      return;
    }
    dismissConfirm();
  };

  const handleCancel = (e) => {
    e.stopPropagation();
    dismissConfirm();
  };

  const handleConfirm = async (e) => {
    e.stopPropagation();
    if (blocked || checking) return;

    setChecking(true);
    try {
      const { commitsNotOnAnyRemote } = await fetchSessionGitStatus(session);
      setUnpushedCount(commitsNotOnAnyRemote);
      if (commitsNotOnAnyRemote > 0 || hasDraftPr) {
        setPendingConfirm(false);
        setShowConfirmModal(true);
        setChecking(false);
        return;
      }
    } catch (err) {
      toastError('Failed to check git status', err);
      setChecking(false);
      return;
    }
    setChecking(false);
    await performArchive();
  };

  const confirmTitle = (() => {
    if (checking) return 'Checking for commits not on any remote…';
    if (archiving || isArchiving) return 'Archiving…';
    const parts = ['Confirm archive'];
    if (unpushedCount > 0) {
      parts.push(`${formatCommitsNotOnAnyRemote(unpushedCount)} will stay local only`);
    }
    return parts.join(' · ');
  })();

  const iconButtonClass = overlay
    ? 'p-0.5 text-faint hover:text-accent rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed'
    : 'p-1 text-faint hover:text-accent hover:bg-control rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

  const archiveLabel = isProvisioning ? 'Archive provisioning session' : 'Archive session';

  const archiveButton = (
    <AnchoredMenu
      open={pendingConfirm}
      onOpenChange={handleOpenChange}
      placement="bottom-end"
      className={`${DROPDOWN_PANEL_CLASS} px-1.5 py-1`}
      reference={({ ref, referenceProps }) => (
        <button
          ref={ref}
          {...referenceProps}
          type="button"
          aria-label={archiveLabel}
          aria-expanded={pendingConfirm}
          aria-haspopup="menu"
          disabled={blocked}
          title={archiveLabel}
          className={iconButtonClass}
          onClick={(e) => {
            e.stopPropagation();
            referenceProps.onClick?.(e);
            if (blocked) return;
            if (pendingConfirm) {
              dismissConfirm();
              return;
            }
            setPendingConfirm(true);
          }}
        >
          {archiving || isArchiving ? (
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
          ) : (
            <Archive className="w-3.5 h-3.5 shrink-0" />
          )}
        </button>
      )}
    >
      <div
        role="menu"
        aria-label="Archive session"
        className="flex items-center gap-0.5"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="text-[10px] font-medium text-faint whitespace-nowrap pr-0.5">
          Archive?
        </span>
        <button
          type="button"
          onClick={handleCancel}
          disabled={archiving}
          title="Cancel"
          aria-label="Cancel"
          className={`${iconButtonClass} hover:text-secondary`}
        >
          <X className="w-3.5 h-3.5 shrink-0" />
        </button>
        <button
          type="button"
          onClick={handleConfirm}
          disabled={blocked || checking}
          title={confirmTitle}
          aria-label="Confirm archive"
          className={`${iconButtonClass} hover:text-success`}
        >
          {archiving || checking ? (
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
          ) : (
            <Check className="w-3.5 h-3.5 shrink-0" />
          )}
        </button>
      </div>
    </AnchoredMenu>
  );

  return (
    <>
      {archiveButton}
      {showConfirmModal && (
        <ArchiveConfirmModal
          prNumber={hasDraftPr ? session.pr_number : null}
          commitsToPush={unpushedCount}
          loading={archiving}
          onConfirm={performArchive}
          onCancel={() => {
            if (archiving) return;
            setShowConfirmModal(false);
            setUnpushedCount(0);
          }}
        />
      )}
    </>
  );
}
