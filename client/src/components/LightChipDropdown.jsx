import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import AnchoredMenu from './AnchoredMenu.jsx';
import Tooltip from './Tooltip.jsx';
import { DROPDOWN_PANEL_CLASS } from '../utils/ui.js';

/** Chip button styles shared with session model / variant pickers. */
export function chipOptionClassName(selected) {
  return `px-2.5 py-1 rounded text-xs transition-colors border disabled:opacity-50 ${
    selected
      ? 'bg-brand/20 border-brand/50 text-warning'
      : 'bg-control border-strong text-fg-muted hover:text-heading hover:border-faint'
  }`;
}

function listOptionClassName(selected, multiLine = false) {
  return `w-full text-left flex ${multiLine ? 'items-start' : 'items-center'} gap-2 px-3 py-2 text-sm transition-colors disabled:opacity-50 ${
    selected ? 'text-fg bg-control-hover' : 'text-fg-muted hover:text-fg hover:bg-control/50'
  }`;
}

const lightChipPanelClassName = `max-w-[min(100vw-2rem,20rem)] max-h-72 overflow-y-auto ${DROPDOWN_PANEL_CLASS} p-2.5`;

const lightListPanelClassName = `min-w-[14rem] max-w-[min(100vw-2rem,18rem)] max-h-[min(24rem,70vh)] overflow-y-auto ${DROPDOWN_PANEL_CLASS} py-1`;

/** List panel without min/max width — pair with `matchTriggerWidth` on the dropdown. */
const lightListPanelMatchTriggerClassName = `max-h-[min(24rem,70vh)] overflow-y-auto ${DROPDOWN_PANEL_CLASS} py-1`;

function defaultPanelClassName(layout, header, matchTriggerWidth) {
  if (layout !== 'list') return lightChipPanelClassName;
  if (header) {
    return `min-w-[14rem] max-w-[min(100vw-2rem,18rem)] ${DROPDOWN_PANEL_CLASS} py-1 overflow-visible`;
  }
  if (matchTriggerWidth) return lightListPanelMatchTriggerClassName;
  return lightListPanelClassName;
}

function triggerShellClass(fullWidth, shrinkableTrigger) {
  if (fullWidth) return 'w-full min-w-0 max-w-full';
  if (shrinkableTrigger) return 'min-w-0 max-w-full w-fit';
  return '';
}

function triggerWidthClass(fullWidth, shrinkableTrigger) {
  if (fullWidth) return 'w-full min-w-0 max-w-full justify-between';
  if (shrinkableTrigger) return 'min-w-0 max-w-full w-fit';
  return 'max-w-full sm:max-w-md';
}

function renderSectionHeading(section, index) {
  if (section.heading) {
    return (
      <div className="px-3 pt-1.5 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-faint">
        {section.heading}
      </div>
    );
  }
  if (index > 0) return <div className="border-t border-strong my-1" />;
  return null;
}

/**
 * @typedef {{ value: string, label: string, icon?: import('react').ReactNode, disabled?: boolean, title?: string, selected?: boolean, detail?: string, description?: string, subtitle?: string }} LightDropdownOption
 * @typedef {{ heading?: string, options: LightDropdownOption[] }} LightDropdownSection
 */

function optionKey(value) {
  return value === '' ? '__empty__' : value;
}

/**
 * Compact trigger + floating menu (chips or vertical list).
 *
 * @param {LightDropdownOption[]} [options]
 * @param {LightDropdownSection[]} [sections]
 * @param {import('react').ReactNode} [header] Stays in the panel; clicks here do not select a value.
 */
export default function LightChipDropdown({
  value,
  onChange,
  options = [],
  sections,
  header,
  footer,
  layout = 'chips',
  label,
  description,
  disabled = false,
  id,
  ariaLabel = 'Choose option',
  placement = 'bottom-start',
  triggerTitle,
  panelClassName,
  triggerClassName = '',
  fullWidth = false,
  matchTriggerWidth = false,
  /** Navbar-style trigger: shrink with truncated label instead of a fixed max width */
  shrinkableTrigger = false,
  /** Override trigger when `value` is not in the option list */
  selectedDisplay,
  /** Accessible name for the trigger button (e.g. agent switcher). */
  triggerAriaLabel,
  /** Show only `triggerIcon` (no label text) */
  iconOnly = false,
  hideChevron = false,
}) {
  const [open, setOpen] = useState(false);
  const flatOptions = sections ? sections.flatMap((s) => s.options) : options;
  const selected = flatOptions.find((o) => o.value === value);
  const triggerContent = selectedDisplay?.content;
  const triggerLabel = selectedDisplay?.label ?? selected?.label ?? 'Select';
  const triggerIcon = selectedDisplay?.icon ?? selected?.icon;

  const resolvedPanelClassName =
    panelClassName ?? defaultPanelClassName(layout, header, matchTriggerWidth);

  const pick = (next) => {
    onChange(next);
    setOpen(false);
  };

  const renderOption = (opt) => {
    const optionDisabled = disabled || opt.disabled;
    const selected = opt.selected ?? opt.value === value;
    const secondaryLine =
      layout === 'list' ? opt.subtitle?.trim() || opt.description?.trim() || '' : '';
    const multiLine = Boolean(secondaryLine);
    const button = (
      <button
        type="button"
        disabled={optionDisabled}
        onClick={() => {
          if (optionDisabled) return;
          pick(opt.value);
        }}
        className={
          layout === 'list'
            ? listOptionClassName(selected, multiLine)
            : chipOptionClassName(selected)
        }
      >
        {opt.icon ? (
          <span className={`shrink-0 flex items-center${multiLine ? ' mt-0.5' : ''}`} aria-hidden>
            {opt.icon}
          </span>
        ) : null}
        {multiLine ? (
          <span className="flex-1 min-w-0">
            <span className="block font-medium text-heading leading-snug">{opt.label}</span>
            <span className="block text-[11px] text-faint font-normal mt-0.5 leading-snug whitespace-normal">
              {secondaryLine}
            </span>
          </span>
        ) : (
          <span className={layout === 'list' ? 'truncate flex-1 min-w-0' : ''}>{opt.label}</span>
        )}
        {layout === 'list' && opt.detail ? (
          <span className="ml-auto text-xs text-faint shrink-0">{opt.detail}</span>
        ) : null}
      </button>
    );

    const keyed = (
      <div key={optionKey(opt.value)} className={layout === 'list' ? 'w-full' : ''}>
        {opt.title ? (
          <Tooltip
            content={opt.title}
            wrap
            placement="left"
            className={layout === 'list' ? 'flex w-full items-stretch' : undefined}
          >
            <span className="block w-full">{button}</span>
          </Tooltip>
        ) : (
          button
        )}
      </div>
    );
    return keyed;
  };

  const triggerBase =
    layout === 'list'
      ? 'text-sm text-secondary hover:text-fg transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:pointer-events-none'
      : 'text-xs text-faint hover:text-secondary transition-colors flex items-center gap-1 disabled:opacity-50 disabled:pointer-events-none';

  return (
    <div className={triggerShellClass(fullWidth, shrinkableTrigger)}>
      {label ? (
        <span
          id={id ? `${id}-label` : undefined}
          className="block text-sm font-medium text-secondary mb-1"
        >
          {label}
        </span>
      ) : null}
      <AnchoredMenu
        open={open && !disabled}
        onOpenChange={setOpen}
        placement={placement}
        matchReferenceWidth={matchTriggerWidth}
        className={resolvedPanelClassName}
        reference={({ ref, referenceProps }) => (
          <button
            type="button"
            ref={ref}
            id={id}
            {...referenceProps}
            disabled={disabled}
            onClick={(e) => {
              referenceProps.onClick?.(e);
              if (!disabled) setOpen((v) => !v);
            }}
            aria-expanded={open}
            aria-haspopup="dialog"
            aria-label={triggerAriaLabel}
            aria-labelledby={label && id ? `${id}-label` : undefined}
            title={triggerTitle ?? (triggerContent ? undefined : triggerLabel)}
            className={`${triggerBase} ${triggerWidthClass(fullWidth, shrinkableTrigger)} ${triggerClassName}`}
          >
            <span
              className={`flex items-center gap-1.5 min-w-0 overflow-hidden${
                shrinkableTrigger && !fullWidth ? '' : ' flex-1'
              }`}
            >
              {triggerIcon ? (
                <span className="shrink-0 flex items-center">{triggerIcon}</span>
              ) : null}
              {!iconOnly
                ? (triggerContent ?? <span className="truncate">{triggerLabel}</span>)
                : null}
            </span>
            {!hideChevron ? (
              <ChevronDown
                className={`w-3 h-3 shrink-0 text-faint transition-transform ${open ? 'rotate-180' : ''}`}
                strokeWidth={2.5}
              />
            ) : null}
          </button>
        )}
      >
        <div
          role="dialog"
          aria-label={ariaLabel}
          className={
            layout === 'list' ? 'flex flex-col overflow-visible' : 'flex flex-wrap gap-1.5'
          }
        >
          {header}
          <div
            className={
              header && layout === 'list' ? 'max-h-[min(22rem,60vh)] overflow-y-auto' : undefined
            }
          >
            {sections
              ? sections.map((section, i) => (
                  <div key={section.heading ?? i}>
                    {renderSectionHeading(section, i)}
                    {section.options.map(renderOption)}
                  </div>
                ))
              : options.map(renderOption)}
            {footer ? <div className="border-t border-strong mt-1 pt-1">{footer}</div> : null}
          </div>
        </div>
      </AnchoredMenu>
      {description ? <p className="mt-1 text-xs text-faint">{description}</p> : null}
    </div>
  );
}
