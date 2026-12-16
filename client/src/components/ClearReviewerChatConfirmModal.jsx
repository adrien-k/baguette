import ConfirmModal from './ConfirmModal.jsx';
import { TEXT_SECONDARY } from '../utils/ui.js';

export default function ClearReviewerChatConfirmModal({ onConfirm, onCancel, loading }) {
  let confirmLabel = 'Clear reviewer chat';
  if (loading) confirmLabel = 'Clearing…';

  return (
    <ConfirmModal
      title="Clear reviewer chat?"
      confirmLabel={confirmLabel}
      loading={loading}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p className={`text-sm ${TEXT_SECONDARY} mb-4`}>
        Start the next review from a new prompt. Existing issues stay as they are.
      </p>
    </ConfirmModal>
  );
}
