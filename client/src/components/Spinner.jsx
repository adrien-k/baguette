import { Loader2 } from 'lucide-react';

const SPINNER_SIZE_CLASS = {
  xs: 'h-3 w-3',
  sm: 'h-3.5 w-3.5',
  md: 'h-5 w-5',
  lg: 'h-6 w-6',
};

/** Lucide spinner. Decorative unless `label` is set, in which case it is a status. */
export function Spinner({ size = 'md', className = '', label }) {
  const sizeClass = SPINNER_SIZE_CLASS[size] ?? SPINNER_SIZE_CLASS.md;
  const icon = (
    <Loader2
      className={`${sizeClass} shrink-0 animate-spin text-fg-muted ${className}`.trim()}
      aria-hidden="true"
    />
  );
  if (!label) return icon;
  return (
    <span role="status" className="inline-flex">
      {icon}
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Centered view placeholder: spinner plus a visible status label. */
export function LoadingState({ label = 'Loading…', size = 'md', className = '' }) {
  return (
    <div
      role="status"
      className={`flex flex-col items-center justify-center gap-2 py-6 text-sm text-faint ${className}`.trim()}
    >
      <Spinner size={size} />
      <span>{label}</span>
    </div>
  );
}
