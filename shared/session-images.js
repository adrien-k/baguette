/**
 * Session media (SaveMedia MCP tool → Files tab, chat thumbnails, PR description sync).
 *
 * Agents embed a stable placeholder in the session description:
 *
 *     {{media:<image_slug>}}
 *     {{image:<image_slug>}}   (legacy, still accepted)
 *
 * The stored file resolves to different URLs depending on the surface:
 * the Details tab shows the local session file URL, and the GitHub PR body
 * shows the (cached) GitHub-hosted asset URL produced by the gh attach
 * (or a public object URL when attach is disabled).
 */

/** Supported image types and their file extensions. */
export const SESSION_IMAGE_MEDIA_TYPES = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

/** Supported video types and their file extensions. */
export const SESSION_VIDEO_MEDIA_TYPES = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

/** All persistable session media types. */
export const SESSION_MEDIA_TYPES = {
  ...SESSION_IMAGE_MEDIA_TYPES,
  ...SESSION_VIDEO_MEDIA_TYPES,
};

const SESSION_MEDIA_EXTENSIONS = new Set(
  Object.values(SESSION_MEDIA_TYPES).map((ext) => ext.slice(1).toLowerCase())
);

/** Public `/api/media/:id` (and legacy `/api/images/:id`) filename check. */
export function isPublicSessionMediaFilename(filename) {
  if (typeof filename !== 'string') return false;
  const match = /^([\w-]{1,64})\.([a-z0-9]{2,5})$/i.exec(filename);
  if (!match) return false;
  return SESSION_MEDIA_EXTENSIONS.has(match[2].toLowerCase());
}

/** Keep oversized payloads out of the conversation; path-based saves print advice instead. */
export const MAX_SESSION_MEDIA_BYTES = 64 * 1024 * 1024;
/** @deprecated Use MAX_SESSION_MEDIA_BYTES */
export const MAX_SESSION_IMAGE_BYTES = MAX_SESSION_MEDIA_BYTES;

const SESSION_MEDIA_PLACEHOLDER_RE = /\{\{(?:image|media):([A-Za-z0-9-]+)\}\}/g;

export function isSessionVideoMediaType(mediaType) {
  return Boolean(mediaType && SESSION_VIDEO_MEDIA_TYPES[mediaType]);
}

export function sessionMediaPlaceholder(imageSlug) {
  return `{{media:${imageSlug}}}`;
}

/** Legacy image placeholder; SaveMedia emits `{{media:…}}`. */
export function sessionImagePlaceholder(imageSlug) {
  return `{{image:${imageSlug}}}`;
}

function placeholderRe() {
  return new RegExp(SESSION_MEDIA_PLACEHOLDER_RE.source, 'g');
}

/** Unique ids across one document, in first-occurrence order. */
export function findSessionImagePlaceholders(text) {
  if (!text) return [];
  const re = placeholderRe();
  const imageSlugs = [];
  let match;
  while ((match = re.exec(text))) imageSlugs.push(match[1]);
  return [...new Set(imageSlugs)];
}

export function hasSessionImagePlaceholders(text) {
  if (!text) return false;
  return placeholderRe().test(text);
}

export function bodyReferencesSessionMedia(body, slug) {
  if (!body || !slug) return false;
  return body.includes(`{{image:${slug}}}`) || body.includes(`{{media:${slug}}}`);
}

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

function mediaEmbedMarkdown(resolved) {
  const url = resolved?.url;
  if (!url) return null;
  const alt =
    String(resolved?.alt_text ?? '').trim() ||
    (isSessionVideoMediaType(resolved.media_type) ? 'video' : 'image');
  if (isSessionVideoMediaType(resolved.media_type) || resolved.kind === 'video') {
    return `<video src="${escapeHtmlAttr(url)}" controls playsinline title="${escapeHtmlAttr(alt)}"></video>`;
  }
  return `![${alt}](${url})`;
}

/**
 * resolver(imageSlug) → `{ url, alt_text, media_type?, kind? }` or null. Placeholders the
 * resolver cannot resolve (unknown id, failed attach) stay in the text untouched.
 */
export function interpolateSessionImagePlaceholders(text, resolver) {
  if (!text) return text ?? '';
  return text.replace(placeholderRe(), (match, imageSlug) => {
    const resolved = resolver ? resolver(imageSlug) : null;
    return mediaEmbedMarkdown(resolved) ?? match;
  });
}

/** Plain-text contexts (session list previews) cannot render media — drop them. */
export function stripSessionImagePlaceholders(text) {
  if (!text) return text ?? '';
  return text.replace(placeholderRe(), '');
}

/**
 * Split text into markdown segments and media placeholder tokens so the UI
 * can render video with a player instead of an `<img>`.
 */
export function splitSessionMediaPlaceholders(text) {
  if (!text) return [];
  const re = placeholderRe();
  const parts = [];
  let lastIndex = 0;
  let match;
  while ((match = re.exec(text))) {
    if (match.index > lastIndex) {
      parts.push({ type: 'text', text: text.slice(lastIndex, match.index) });
    }
    parts.push({ type: 'media', slug: match[1], raw: match[0] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return parts;
}

/**
 * The media URL the Details tab renders from — the authenticated,
 * session-scoped file endpoint. Same-origin as the SPA, so `<img>` / `<video>`
 * tags pick up the session cookie automatically.
 */
export function localSessionImageUrl(row, origin = '') {
  const base = origin ? origin.replace(/\/$/, '') : '';
  return `${base}/api/session-media/${row.id}/file`;
}

/** Path of a stored file inside IMAGES_DIR. */
export function sessionImageFileName(imageSlug, fileExt) {
  return `${imageSlug}${fileExt}`;
}

/**
 * Replace `{{image:<slug>}}` / `{{media:<slug>}}` placeholders in markdown using
 * `session_images` rows, preferring `github_url` when already attached and
 * falling back to the authenticated local `/api/session-media/:id/file` URL.
 */
export function resolveSessionImagePlaceholders(text, imageRows, origin = '') {
  if (!text) return text ?? '';
  if (!hasSessionImagePlaceholders(text) || !imageRows?.length) return text;
  const rowsBySlug = new Map();
  for (const row of imageRows) {
    if (row?.image_slug) rowsBySlug.set(row.image_slug, row);
  }
  return interpolateSessionImagePlaceholders(text, (imageSlug) => {
    const row = rowsBySlug.get(imageSlug);
    if (!row) return null;
    return {
      url: row.github_url || localSessionImageUrl(row, origin),
      alt_text: row.alt_text,
      media_type: row.media_type,
    };
  });
}

/**
 * The public, unauthenticated media URL the instance serves at
 * `/api/media/:slug.ext` — the same URL embedded in PR bodies when image
 * attach is disabled. Works for every viewer, signed in or not.
 * Legacy `/api/images/:slug.ext` URLs remain valid via the same handler.
 */
export function publicSessionImageUrl(row, origin = '') {
  const base = origin ? origin.replace(/\/$/, '') : '';
  return `${base}/api/media/${row.image_slug}${row.file_ext}`;
}
