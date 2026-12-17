import { ChevronDown } from 'lucide-react';

/** Compact count + chevron used to hide nested rows (agents, integration sessions). */
export default function CountChevronToggle({
  count,
  expanded,
  onToggle,
  testId,
  expandLabel,
  collapseLabel,
}) {
  const label = expanded ? collapseLabel : expandLabel;
  return (
    <button
      type="button"
      data-testid={testId}
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-line/70 bg-control/60 px-1.5 py-0.5 text-[10px] leading-3.5 font-medium text-fg-muted transition-colors hover:bg-control-hover hover:text-fg"
    >
      <span className="tabular-nums">{count}</span>
      <ChevronDown
        className={`h-3 w-3 transition-transform ${expanded ? '' : '-rotate-90'}`}
        aria-hidden
      />
    </button>
  );
}
