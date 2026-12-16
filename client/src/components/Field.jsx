import { TEXT_FAINT, TEXT_SECONDARY } from '../utils/ui.js';

const LABEL_CLASS = `text-sm font-medium ${TEXT_SECONDARY}`;

function FieldLabel({ label, htmlFor }) {
  if (htmlFor) {
    return (
      <label htmlFor={htmlFor} className={LABEL_CLASS}>
        {label}
      </label>
    );
  }
  return <span className={LABEL_CLASS}>{label}</span>;
}

/** Label + optional hint + control, used in settings and dialogs. */
export default function Field({
  label,
  hint,
  labelAccessory,
  children,
  className = 'mb-4',
  htmlFor,
  asFieldset = false,
}) {
  const hintEl = hint ? <p className={`text-xs ${TEXT_FAINT} mb-2`}>{hint}</p> : null;

  if (asFieldset) {
    return (
      <fieldset className={`m-0 min-w-0 border-0 p-0 ${className}`}>
        {label ? (
          <legend className="mb-1">
            <span className={`inline-flex items-center gap-1.5 ${LABEL_CLASS}`}>
              {label}
              {labelAccessory}
            </span>
          </legend>
        ) : null}
        {hintEl}
        {children}
      </fieldset>
    );
  }

  return (
    <div className={className}>
      {label ? (
        <div className="flex items-center gap-1.5 mb-1">
          <FieldLabel label={label} htmlFor={htmlFor} />
          {labelAccessory}
        </div>
      ) : null}
      {hintEl}
      {children}
    </div>
  );
}
