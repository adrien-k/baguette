/** Session id (`#42`) for session list rows, shown beside the repo badge. */
export default function SessionIdLabel({ sessionId, className = '' }) {
  if (sessionId == null) return null;
  return (
    <span
      data-testid="session-id-label"
      title="Session ID"
      className={`shrink-0 font-mono text-[11px] leading-snug text-faint tabular-nums ${className}`.trim()}
    >
      #{sessionId}
    </span>
  );
}
