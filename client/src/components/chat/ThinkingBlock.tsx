import { useRef, useState } from 'react';

export default function ThinkingBlock({
  block,
  isLatestMessage,
}: {
  block: { thinking?: string | null };
  isLatestMessage?: boolean;
}) {
  const [forceExpanded, setForceExpanded] = useState<boolean | null>(null);
  const expanded = forceExpanded !== null ? forceExpanded : Boolean(isLatestMessage);
  const fromKeyboard = useRef(false);

  const toggle = () => {
    setForceExpanded((current) => {
      if (current !== null) return !current;
      return !expanded;
    });
  };

  return (
    <div className="text-xs text-faint overflow-hidden">
      <button
        type="button"
        aria-expanded={expanded}
        className="w-full px-3 py-2 text-left font-medium"
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          fromKeyboard.current = true;
          toggle();
          queueMicrotask(() => {
            fromKeyboard.current = false;
          });
        }}
        onKeyUp={(event) => {
          if (event.key === ' ') event.preventDefault();
        }}
        onClick={() => {
          if (fromKeyboard.current) {
            fromKeyboard.current = false;
            return;
          }
          toggle();
        }}
      >
        Thinking...
      </button>
      {expanded && (
        <div className="px-3 py-2 text-faint whitespace-pre-wrap max-h-64 overflow-auto">
          {block.thinking}
        </div>
      )}
    </div>
  );
}
