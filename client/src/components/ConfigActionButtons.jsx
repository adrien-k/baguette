import { Pencil, PlugZap, Plus, Trash2 } from 'lucide-react';
import {
  DANGER_GHOST_BUTTON_CLASS,
  DANGER_GHOST_BUTTON_MD_CLASS,
  NEUTRAL_BUTTON_CLASS,
  NEUTRAL_BUTTON_MD_CLASS,
  PRIMARY_BUTTON_HEADER,
  PRIMARY_BUTTON_SIZED,
} from '../utils/buttonStyles.js';

function iconSizeClass(size) {
  return size === 'md' ? 'w-4 h-4 shrink-0' : 'w-3.5 h-3.5 shrink-0';
}

/**
 * Primary "Add …" button for configuration section headers (`size="sm"`)
 * and inline creation forms (`size="md"`).
 */
export function ConfigAddButton({
  children = 'Add',
  icon: Icon = Plus,
  size = 'sm',
  type = 'button',
  className = '',
  ...props
}) {
  const baseClass =
    size === 'md' ? `${PRIMARY_BUTTON_SIZED} gap-1.5 shrink-0` : PRIMARY_BUTTON_HEADER;
  return (
    <button type={type} className={`${baseClass} ${className}`.trim()} {...props}>
      {Icon ? <Icon className={iconSizeClass(size)} aria-hidden /> : null}
      {children}
    </button>
  );
}

/**
 * Neutral action button for configuration list rows (`size="sm"`)
 * and forms/modals (`size="md"`), e.g. Connect, Refresh, View.
 */
export function ConfigActionButton({
  children,
  icon: Icon = null,
  iconClassName = '',
  size = 'sm',
  type = 'button',
  className = '',
  ...props
}) {
  const baseClass = size === 'md' ? NEUTRAL_BUTTON_MD_CLASS : NEUTRAL_BUTTON_CLASS;
  return (
    <button type={type} className={`${baseClass} ${className}`.trim()} {...props}>
      {Icon ? (
        <Icon className={`${iconSizeClass(size)} ${iconClassName}`.trim()} aria-hidden />
      ) : null}
      {children}
    </button>
  );
}

/** Standardized Edit button for configuration list rows. */
export function ConfigEditButton({ children = 'Edit', size = 'sm', ...props }) {
  return (
    <ConfigActionButton icon={Pencil} size={size} {...props}>
      {children}
    </ConfigActionButton>
  );
}

/** Standardized Remove / Delete button for configuration list rows and form/modal footers. */
export function ConfigRemoveButton({
  children = 'Remove',
  size = 'sm',
  busy = false,
  busyLabel = 'Removing…',
  icon: Icon = Trash2,
  type = 'button',
  className = '',
  disabled = false,
  ...props
}) {
  const baseClass = size === 'md' ? DANGER_GHOST_BUTTON_MD_CLASS : DANGER_GHOST_BUTTON_CLASS;
  return (
    <button
      type={type}
      disabled={disabled || busy}
      className={`${baseClass} ${className}`.trim()}
      {...props}
    >
      {Icon ? <Icon className={iconSizeClass(size)} aria-hidden /> : null}
      {busy ? busyLabel : children}
    </button>
  );
}

/**
 * Standardized "Test connection" button for configuration list rows (`size="sm"`)
 * and configuration forms/modals (`size="md"`).
 */
export function TestConnectionButton({
  testing = false,
  label = 'Test connection',
  testingLabel = 'Testing…',
  size = 'md',
  disabled = false,
  className = '',
  ...props
}) {
  const baseClass = size === 'md' ? NEUTRAL_BUTTON_MD_CLASS : NEUTRAL_BUTTON_CLASS;
  const iconClass = `${iconSizeClass(size)} ${testing ? 'animate-pulse' : ''}`.trim();
  return (
    <button
      type="button"
      disabled={disabled || testing}
      className={`${baseClass} ${className}`.trim()}
      {...props}
    >
      <PlugZap className={iconClass} aria-hidden />
      {testing ? testingLabel : label}
    </button>
  );
}
