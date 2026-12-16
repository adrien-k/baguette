import { useState } from 'react';
import { Spinner } from '../Spinner.jsx';

/** Quiet one-line tool block: read-only tools, MCP ops, and other low-noise calls. */

export function hasToolInput(input: unknown): boolean {
  return input != null && typeof input === 'object' && Object.keys(input).length > 0;
}

export function formatToolInput(input: unknown): string {
  return JSON.stringify(input, null, 2);
}

function toolResultText(result: unknown, isError?: boolean): string {
  if (typeof result === 'string' && !result.trim() && isError) return 'Tool call failed';
  if (typeof result === 'string') return result;
  return JSON.stringify(result, null, 2);
}

export default function QuietToolBlock({
  icon = '↳',
  label,
  detail,
  isError,
  result,
  input,
}: {
  icon?: string | null;
  label?: string | null;
  detail?: string | null;
  isError?: boolean;
  result?: unknown;
  input?: unknown;
}) {
  const [expanded, setExpanded] = useState(false);
  const isRunning = result == null;
  const showInput = hasToolInput(input);
  // Completed typed rows pass an empty result when there is nothing to show.
  const showResult =
    result != null && (typeof result !== 'string' || result.trim() !== '' || isError);
  const showExpandedBody = expanded && (showInput || showResult);

  return (
    <div className="text-xs font-mono py-0.5 pl-1 overflow-hidden">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
        className="flex w-full items-center gap-1.5 text-left text-faint cursor-pointer"
      >
        <span>{icon ?? '↳'}</span>
        <span className={isError ? 'text-danger' : ''}>{label}</span>
        {detail && <span className="truncate text-faint">{detail}</span>}
        {isError && <span className="text-danger ml-0.5">[error]</span>}
        {isRunning && !isError && <Spinner size="xs" />}
      </button>
      {showExpandedBody && (
        <div className="mt-1 pl-3 space-y-2">
          {showInput && (
            <div>
              <div className="text-faint font-medium mb-0.5">Input</div>
              <pre className="text-faint whitespace-pre-wrap overflow-auto max-h-48">
                {formatToolInput(input)}
              </pre>
            </div>
          )}
          {showResult && (
            <div>
              {showInput && <div className="text-faint font-medium mb-0.5">Result</div>}
              <pre className="text-faint whitespace-pre-wrap overflow-auto max-h-48">
                {toolResultText(result, isError)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
