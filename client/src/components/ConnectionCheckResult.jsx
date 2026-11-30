import { CheckCircle2, MinusCircle, XCircle } from 'lucide-react';

function CheckRow({ check }) {
  let Icon = MinusCircle;
  let iconColor = 'text-faint';
  let textColor = 'text-faint';
  if (check.ok === true) {
    Icon = CheckCircle2;
    iconColor = 'text-success';
    textColor = 'text-secondary';
  } else if (check.ok === false) {
    Icon = XCircle;
    iconColor = 'text-danger';
    textColor = 'text-danger';
  }
  return (
    <div className="flex items-start gap-1.5 text-xs">
      <Icon className={`w-3.5 h-3.5 shrink-0 mt-px ${iconColor}`} aria-hidden />
      <span className={textColor}>
        {check.label}
        {check.detail ? ` — ${check.detail}` : ''}
      </span>
    </div>
  );
}

/**
 * Shared connectivity-check result box used by MCP servers and Agent configurations.
 */
export default function ConnectionCheckResult({ result, extraNotice = null, className = '' }) {
  if (!result?.checks?.length) return null;
  const border = result.ok ? 'border-success/40' : 'border-danger/40';
  return (
    <div className={`rounded-lg border px-3 py-2 space-y-1.5 ${border} ${className}`.trim()}>
      {result.base_url ? (
        <p className="text-xs text-faint font-mono truncate">{result.base_url}</p>
      ) : null}
      {result.checks.map((check) => (
        <CheckRow key={check.id} check={check} />
      ))}
      {extraNotice}
    </div>
  );
}
