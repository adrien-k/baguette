/* eslint-disable react-hooks/refs -- @floating-ui callback refs (setFloating) */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  FloatingFocusManager,
  FloatingPortal,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from '@floating-ui/react';
import { X } from 'lucide-react';
import { MODAL_OVERLAY_CLASS, MODAL_PANEL_CLASS, TEXT_FAINT, TEXT_PRIMARY } from '../utils/ui.js';

const ModalContext = createContext(null);

function overlayClassNames(backdropClassName, overlayClassName) {
  if (backdropClassName) {
    return `fixed inset-0 z-50 overflow-y-auto ${backdropClassName} ${overlayClassName}`.trim();
  }
  return `${MODAL_OVERLAY_CLASS} ${overlayClassName}`.trim();
}

function stageClassNames(fullScreen, stageClassName) {
  if (stageClassName) return stageClassName;
  if (fullScreen) return 'flex h-full min-h-full items-center justify-center p-0 sm:p-4';
  return 'flex min-h-full items-center justify-center p-4';
}

function panelClassNames({ fullScreen, maxWidth, padding, panelClassName }) {
  if (fullScreen) return panelClassName;
  return `${MODAL_PANEL_CLASS} ${maxWidth} ${padding} ${panelClassName}`.trim();
}

function dialogAriaProps(ariaLabel, titleId) {
  if (ariaLabel) return { 'aria-modal': true, 'aria-label': ariaLabel };
  return { 'aria-modal': true, 'aria-labelledby': titleId };
}

/**
 * Centered dialog. Scrim clicks close only when `onBackdropClick` is set.
 * Confirmations omit it and close from buttons, the header Close control, or
 * Escape when a close handler is registered and the dialog is not disabled /
 * non-dismissible.
 *
 * `backdropClassName` replaces the default `bg-scrim` overlay color.
 * `panelClassName` is appended on the standard frame. `fullScreen` drops that
 * frame (max width, padding, surface) so the caller supplies `panelClassName`,
 * and uses a flush mobile stage (`p-0 sm:p-4`). Override the stage with
 * `stageClassName`.
 *
 * `onClose` may be passed here or only on `ModalHeader`. The header registers
 * its callback so Escape dismisses either way. A header callback wins when
 * both are set, matching the Close button.
 */
export default function Modal({
  children,
  overlayClassName = '',
  backdropClassName = '',
  panelClassName = '',
  stageClassName = '',
  fullScreen = false,
  ariaLabel,
  maxWidth = 'max-w-sm',
  padding = 'p-6',
  onClose: onCloseProp,
  onBackdropClick,
  disabled: disabledProp = false,
  dismissible = true,
}) {
  const titleId = useId();
  const [headerOnClose, setHeaderOnClose] = useState(null);
  const [headerDisabled, setHeaderDisabled] = useState(false);

  const registerHeaderDismiss = useCallback((next) => {
    const nextOnClose = typeof next.onClose === 'function' ? next.onClose : null;
    const nextDisabled = Boolean(next.disabled);
    setHeaderOnClose((prev) => (prev === nextOnClose ? prev : nextOnClose));
    setHeaderDisabled((prev) => (prev === nextDisabled ? prev : nextDisabled));
  }, []);

  const disabled = disabledProp || headerDisabled;
  let onClose = null;
  if (typeof headerOnClose === 'function') {
    onClose = headerOnClose;
  } else if (typeof onCloseProp === 'function') {
    onClose = onCloseProp;
  }

  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current = () => {
      if (disabled || !dismissible || typeof onClose !== 'function') return;
      onClose();
    };
  }, [disabled, dismissible, onClose]);

  const handleOpenChange = useCallback((open) => {
    if (open) return;
    closeRef.current?.();
  }, []);

  const { context, refs } = useFloating({
    open: true,
    onOpenChange: handleOpenChange,
  });

  const dismiss = useDismiss(context, {
    enabled: Boolean(onClose) && !disabled && dismissible,
    escapeKey: true,
    outsidePress: false,
  });
  const role = useRole(context, { role: 'dialog' });
  const { getFloatingProps } = useInteractions([dismiss, role]);

  const contextValue = useMemo(
    () => ({
      titleId,
      onClose,
      disabled,
      dismissible,
      registerHeaderDismiss,
    }),
    [titleId, onClose, disabled, dismissible, registerHeaderDismiss]
  );

  const handleBackdropClick = (event) => {
    if (event.target !== event.currentTarget) return;
    if (disabled || !dismissible || typeof onBackdropClick !== 'function') return;
    onBackdropClick(event);
  };

  const dialog = (
    <div className={overlayClassNames(backdropClassName, overlayClassName)}>
      <div className={stageClassNames(fullScreen, stageClassName)} onClick={handleBackdropClick}>
        <FloatingFocusManager context={context} modal returnFocus>
          <div
            ref={refs.setFloating}
            className={panelClassNames({ fullScreen, maxWidth, padding, panelClassName })}
            {...getFloatingProps(dialogAriaProps(ariaLabel, titleId))}
          >
            {children}
          </div>
        </FloatingFocusManager>
      </div>
    </div>
  );

  return (
    <ModalContext.Provider value={contextValue}>
      <FloatingPortal>{dialog}</FloatingPortal>
    </ModalContext.Provider>
  );
}

export function ModalHeader({ title, icon: Icon, onClose, disabled = false }) {
  const modal = useContext(ModalContext);
  const fallbackTitleId = useId();
  const titleId = modal ? modal.titleId : fallbackTitleId;
  const onCloseRef = useRef(onClose);
  const registerHeaderDismiss = modal ? modal.registerHeaderDismiss : null;
  const hasOnClose = typeof onClose === 'function';

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!registerHeaderDismiss) return undefined;
    const registeredOnClose = hasOnClose ? () => onCloseRef.current() : null;
    registerHeaderDismiss({ onClose: registeredOnClose, disabled });
    return () => {
      registerHeaderDismiss({ onClose: null, disabled: false });
    };
  }, [registerHeaderDismiss, hasOnClose, disabled]);

  const buttonDisabled = disabled || Boolean(modal?.disabled) || modal?.dismissible === false;

  return (
    <div className="flex items-start justify-between mb-4">
      <div className="flex items-center gap-2 min-w-0">
        {Icon ? <Icon className="w-4 h-4 shrink-0 text-accent" /> : null}
        <h3 id={titleId} className={`${TEXT_PRIMARY} font-semibold`}>
          {title}
        </h3>
      </div>
      {onClose ? (
        <button
          type="button"
          onClick={onClose}
          disabled={buttonDisabled}
          aria-label="Close"
          className={`${TEXT_FAINT} hover:text-secondary p-1 -m-1 disabled:opacity-50`}
        >
          <X className="w-4 h-4" />
        </button>
      ) : null}
    </div>
  );
}

export function ModalTitle({ as: Tag = 'h2', className = '', children }) {
  const modal = useContext(ModalContext);
  const fallbackTitleId = useId();
  const titleId = modal ? modal.titleId : fallbackTitleId;
  return (
    <Tag id={titleId} className={className}>
      {children}
    </Tag>
  );
}

export function ModalActions({ children, className = 'flex gap-3 justify-end mt-6' }) {
  return <div className={className}>{children}</div>;
}
