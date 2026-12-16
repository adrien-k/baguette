import { useState, useCallback } from 'react';
import { Copy, Check } from 'lucide-react';
import { toastError } from '../../utils/toastError.jsx';

/** Small hover-reveal copy button; wrap the parent in a `group` for the hover effect. */
export default function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      toastError('Failed to copy', err);
    }
  }, [text]);

  return (
    <button
      type="button"
      aria-label="Copy"
      onClick={handleCopy}
      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity p-1 rounded hover:bg-control-hover text-faint hover:text-secondary"
      title="Copy"
    >
      {copied ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
    </button>
  );
}
