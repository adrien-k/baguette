import type { SessionFileBlock as SessionFileBlockType } from '@baguette/shared/message-types.ts';
import { formatSessionFileSize, sessionFileDownloadPath } from '@baguette/shared/session-files.js';
import { File as FileIcon } from 'lucide-react';

export default function SessionFileBlock({ block }: { block: SessionFileBlockType }) {
  const href = sessionFileDownloadPath(block.session_file_id);
  const size = block.size_bytes != null ? formatSessionFileSize(block.size_bytes) : null;

  return (
    <a
      href={href}
      download={block.filename}
      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-strong bg-control px-2 py-1 text-xs text-secondary hover:bg-control-hover hover:text-heading transition-colors"
      title={`Download ${block.filename}`}
    >
      <FileIcon className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
      <span className="truncate font-mono">{block.filename}</span>
      {size ? <span className="shrink-0 tabular-nums text-faint">{size}</span> : null}
    </a>
  );
}
