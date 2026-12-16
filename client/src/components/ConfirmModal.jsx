import Modal, { ModalActions, ModalHeader } from './Modal.jsx';
import {
  DANGER_BUTTON_SIZED,
  GHOST_BUTTON_CLASS,
  OK_BUTTON_SIZED,
  PRIMARY_BUTTON_SIZED,
} from '../utils/buttonStyles.js';

function confirmButtonClass(variant) {
  if (variant === 'danger') return DANGER_BUTTON_SIZED;
  if (variant === 'ok') return OK_BUTTON_SIZED;
  return PRIMARY_BUTTON_SIZED;
}

export default function ConfirmModal({
  open = true,
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  variant = 'primary',
  loading = false,
  confirmDisabled = false,
  maxWidth = 'max-w-md',
  onConfirm,
  onCancel,
}) {
  if (!open) return null;

  return (
    <Modal maxWidth={maxWidth} onClose={onCancel} disabled={loading}>
      <ModalHeader title={title} onClose={onCancel} disabled={loading} />
      {children}
      <ModalActions>
        <button type="button" onClick={onCancel} disabled={loading} className={GHOST_BUTTON_CLASS}>
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={loading || confirmDisabled}
          className={confirmButtonClass(variant)}
        >
          {confirmLabel}
        </button>
      </ModalActions>
    </Modal>
  );
}
