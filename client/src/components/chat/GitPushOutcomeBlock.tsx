import { AlertTriangle, ArrowUpToLine, CheckCircle2 } from 'lucide-react';

type GitPushOutcome = 'pushed' | 'canceled' | 'failed';

function pushOutcomeHeading(pushed: boolean, canceled: boolean, failed: boolean) {
  if (pushed) return 'Push approved';
  if (canceled) return 'Push rejected';
  if (failed) return 'Push failed';
  return 'GitPush outcome';
}

function pushOutcomeIcon(pushed: boolean, failed: boolean) {
  if (pushed) return <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden />;
  if (failed) return <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />;
  return <ArrowUpToLine className="w-4 h-4 shrink-0" aria-hidden />;
}

function pushOutcomeIconClass(pushed: boolean, failed: boolean, canceled: boolean) {
  if (pushed) return 'text-success';
  if (failed) return 'text-danger';
  if (canceled) return 'text-faint';
  return 'text-muted';
}

function pushBranchLabel(sourceBranch?: string | null, targetBranch?: string | null) {
  if (sourceBranch && targetBranch) return `${sourceBranch} → origin/${targetBranch}`;
  if (targetBranch) return `origin/${targetBranch}`;
  return sourceBranch;
}

function renderPushOutcomeBody(failed: boolean, error?: string | null, fallbackText?: string) {
  if (failed && error) {
    return (
      <pre className="text-xs text-danger whitespace-pre-wrap break-words bg-danger/10 border border-danger/25 rounded p-2">
        {error}
      </pre>
    );
  }
  if (fallbackText) return <CollapsibleFallback text={fallbackText} />;
  return null;
}

export default function GitPushOutcomeBlock({
  outcome,
  error,
  targetBranch,
  sourceBranch,
  fallbackText,
}: {
  outcome?: GitPushOutcome | null;
  error?: string | null;
  targetBranch?: string | null;
  sourceBranch?: string | null;
  fallbackText?: string;
}) {
  const pushed = outcome === 'pushed';
  const canceled = outcome === 'canceled';
  const failed = outcome === 'failed';

  const heading = pushOutcomeHeading(pushed, canceled, failed);
  const iconClass = pushOutcomeIconClass(pushed, failed, canceled);

  return (
    <div className="space-y-2 text-sm">
      <div className={`flex items-center gap-2 font-medium ${iconClass}`}>
        {pushOutcomeIcon(pushed, failed)}
        <span>{heading}</span>
      </div>
      {(sourceBranch || targetBranch) && (
        <div className="text-faint text-xs font-mono">
          {pushBranchLabel(sourceBranch, targetBranch)}
        </div>
      )}
      {renderPushOutcomeBody(failed, error, fallbackText)}
    </div>
  );
}

function CollapsibleFallback({ text }: { text: string }) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const lines = trimmed.split('\n');
  if (lines.length <= 4) {
    return <p className="text-muted whitespace-pre-wrap">{trimmed}</p>;
  }
  return (
    <details className="text-muted">
      <summary className="cursor-pointer text-xs text-faint">Details</summary>
      <pre className="mt-2 text-xs whitespace-pre-wrap">{trimmed}</pre>
    </details>
  );
}
