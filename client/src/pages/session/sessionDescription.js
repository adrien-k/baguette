/**
 * Rewrites absolute Baguette media URLs (`<PUBLIC_HOST>/api/media/<id>` and
 * the legacy `/api/images/<id>` path) to same-origin `/api/media/…` so they
 * render even when the API host that generated them is not publicly reachable.
 */
export function localizeSessionImageUrls(markdown) {
  if (!markdown) return markdown ?? '';
  return markdown.replace(
    /https?:\/\/[^)\s"'<>]+\/api\/(?:images|media)\/([\w.-]+)/g,
    '/api/media/$1'
  );
}
