import ConfirmModal from './ConfirmModal.jsx';
import { TEXT_SECONDARY } from '../utils/ui.js';

export default function TaskConfirmModal({
  taskLabel,
  description,
  runPreview,
  onConfirm,
  onCancel,
}) {
  const detail =
    description?.trim() ||
    'This task will run in the session worktree with the session environment.';

  return (
    <ConfirmModal
      title={`Run ${taskLabel}?`}
      confirmLabel="Run"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p className={`text-sm ${TEXT_SECONDARY} mb-3`}>{detail}</p>
      {runPreview ? (
        <pre className="text-xs font-mono text-secondary bg-control border border-line rounded-md p-3 overflow-x-auto whitespace-pre-wrap">
          {runPreview}
        </pre>
      ) : null}
    </ConfirmModal>
  );
}
