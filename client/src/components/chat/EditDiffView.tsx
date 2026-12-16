import { diffLines } from 'diff';
import { DIFF_LINE_WRAP_CLASS, DIFF_SCROLL_WRAP_CLASS } from '../../utils/diffLineWrap.js';

function diffPartPrefix(part: { added?: boolean; removed?: boolean }) {
  if (part.added) return '+';
  if (part.removed) return '-';
  return ' ';
}

function diffPartClass(part: { added?: boolean; removed?: boolean }) {
  if (part.added) return 'bg-success/12 text-success';
  if (part.removed) return 'bg-danger/12 text-danger';
  return 'text-faint';
}

function EditDiffPreview({
  oldString,
  newString,
  maxLines = 7,
  onExpand,
}: {
  oldString?: string;
  newString?: string;
  maxLines?: number;
  onExpand?: () => void;
}) {
  const parts = diffLines(oldString ?? '', newString ?? '');
  const lines: { prefix: string; cls: string; line: string; changed: boolean }[] = [];
  for (const part of parts) {
    if (part.added || part.removed) {
      const prefix = part.added ? '+' : '-';
      const cls = part.added ? 'text-success' : 'text-danger';
      const raw = part.value.split('\n');
      if (raw[raw.length - 1] === '') raw.pop();
      for (const line of raw) {
        lines.push({ prefix, cls, line, changed: true });
        if (lines.length >= maxLines) break;
      }
    }
    if (lines.length >= maxLines) break;
  }
  const totalChanged = parts.reduce((acc, p) => {
    if (!p.added && !p.removed) return acc;
    const raw = p.value.split('\n');
    if (raw[raw.length - 1] === '') raw.pop();
    return acc + raw.length;
  }, 0);
  const remaining = totalChanged - maxLines;

  return (
    <pre className={`px-3 sm:px-4 pb-2 text-xs font-mono bg-transparent ${DIFF_LINE_WRAP_CLASS}`}>
      {lines.map((l, i) => (
        <div key={i} className={`${l.cls} ${DIFF_LINE_WRAP_CLASS}`}>
          {l.prefix}
          {l.line}
        </div>
      ))}
      {remaining > 0 && (
        <button
          onClick={onExpand}
          className="text-faint hover:text-fg-muted transition-colors text-left"
        >
          &hellip; {remaining} more line{remaining !== 1 ? 's' : ''}
        </button>
      )}
    </pre>
  );
}

function DiffStringView({
  diffString,
  maxLines,
  onExpand,
}: {
  diffString?: string | null;
  maxLines?: number;
  onExpand?: () => void;
}) {
  const lines = (diffString || '').split('\n');
  const displayLines: { cls: string; text: string; changed: boolean }[] = [];
  for (const line of lines) {
    if (line.startsWith('---') || line.startsWith('+++')) continue;
    const ch = line[0];
    if (ch === '+') displayLines.push({ cls: 'text-success', text: line, changed: true });
    else if (ch === '-') displayLines.push({ cls: 'text-danger', text: line, changed: true });
    else if (line.startsWith('@@'))
      displayLines.push({ cls: 'text-info/80', text: line, changed: false });
    else displayLines.push({ cls: 'text-faint', text: line, changed: false });
    if (maxLines && displayLines.length >= maxLines) break;
  }
  const totalChanged = lines.filter((l) => l[0] === '+' || l[0] === '-').length;
  const remaining = totalChanged - displayLines.filter((l) => l.changed).length;
  return (
    <pre className={`px-3 sm:px-4 pb-2 text-xs font-mono bg-transparent ${DIFF_LINE_WRAP_CLASS}`}>
      {displayLines.map((l, i) => (
        <div key={i} className={`${l.cls} ${DIFF_LINE_WRAP_CLASS}`}>
          {l.text}
        </div>
      ))}
      {remaining > 0 && onExpand && (
        <button
          onClick={onExpand}
          className="text-faint hover:text-fg-muted transition-colors text-left"
        >
          &hellip; {remaining} more line{remaining !== 1 ? 's' : ''}
        </button>
      )}
    </pre>
  );
}

/**
 * Renders a diff for Edit/Write tool calls.
 *
 * Pass oldString=null to signal "no string inputs available" — the stored
 * `diffString` (when present) will be used instead. Pass oldString="" for
 * Write (new file, all additions).
 *
 * collapsed=true → compact preview (5 lines); collapsed=false → full diff.
 */
export default function EditDiffView({
  oldString,
  newString,
  diffString,
  collapsed = false,
  onExpand,
  label = 'Changes',
}: {
  oldString?: string | null;
  newString?: string | null;
  diffString?: string | null;
  collapsed?: boolean;
  onExpand?: () => void;
  label?: string;
}) {
  const useStoredDiff = diffString != null && oldString == null;

  if (collapsed) {
    return useStoredDiff ? (
      <DiffStringView diffString={diffString} maxLines={7} onExpand={onExpand} />
    ) : (
      <EditDiffPreview
        oldString={oldString ?? ''}
        newString={newString ?? ''}
        onExpand={onExpand}
      />
    );
  }

  return (
    <div>
      <div className="text-faint font-medium mb-1">{label}</div>
      {useStoredDiff ? (
        <div
          className={`text-xs font-mono max-h-96 rounded bg-page/50 py-1 ${DIFF_SCROLL_WRAP_CLASS}`}
        >
          <DiffStringView diffString={diffString} />
        </div>
      ) : (
        <pre
          className={`text-xs font-mono max-h-96 rounded bg-page/50 ${DIFF_SCROLL_WRAP_CLASS} ${DIFF_LINE_WRAP_CLASS}`}
        >
          {diffLines(oldString ?? '', newString ?? '').flatMap((part, i) => {
            const prefix = diffPartPrefix(part);
            const cls = diffPartClass(part);
            const lines = part.value.split('\n');
            if (lines[lines.length - 1] === '') lines.pop();
            return lines.map((line, li) => (
              <div key={`${i}-${li}`} className={`px-2 ${cls} ${DIFF_LINE_WRAP_CLASS}`}>
                {prefix}
                {line}
              </div>
            ));
          })}
        </pre>
      )}
    </div>
  );
}
