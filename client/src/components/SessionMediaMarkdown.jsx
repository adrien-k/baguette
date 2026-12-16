import MarkdownContent from './MarkdownContent.jsx';
import SessionMediaVignette from './SessionMediaVignette.jsx';
import {
  localSessionImageUrl,
  publicSessionImageUrl,
  splitSessionMediaPlaceholders,
} from '@baguette/shared/session-images.js';

function mediaRowUrl(row, origin, publicUrls) {
  if (row.github_url) return row.github_url;
  if (publicUrls) return publicSessionImageUrl(row, origin);
  return localSessionImageUrl(row, origin);
}

/**
 * Renders markdown interleaved with session image/video vignettes for
 * `{{media:…}}` / `{{image:…}}` placeholders.
 */
export default function SessionMediaMarkdown({
  text,
  rows = [],
  origin = '',
  hardBreaks = false,
  publicUrls = false,
}) {
  const rowsBySlug = new Map();
  for (const row of rows) {
    if (row?.image_slug) rowsBySlug.set(row.image_slug, row);
  }

  const parts = splitSessionMediaPlaceholders(text ?? '');
  if (parts.length === 0) return null;

  return (
    <div>
      {parts.map((part, index) => {
        if (part.type === 'text') {
          if (!part.text) return null;
          return (
            <MarkdownContent key={index} hardBreaks={hardBreaks}>
              {part.text}
            </MarkdownContent>
          );
        }
        const row = rowsBySlug.get(part.slug);
        if (!row) {
          return (
            <span key={index} className="font-mono text-xs text-faint">
              {part.raw}
            </span>
          );
        }
        const url = mediaRowUrl(row, origin, publicUrls);
        return (
          <div key={index} className="my-2">
            <SessionMediaVignette
              src={url}
              alt={row.alt_text || 'media'}
              mediaType={row.media_type}
            />
          </div>
        );
      })}
    </div>
  );
}
