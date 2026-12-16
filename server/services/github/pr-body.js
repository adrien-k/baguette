import { PUBLIC_HOST } from '../../config.js';
import { hasSessionImagePlaceholders } from '../../../shared/session-images.js';
import {
  escapeGithubHashRefs,
  unescapeGithubHashRefs,
} from '../../../shared/agent-display-title.js';

export const BAGUETTE_DESCRIPTION_MARKER = '<!-- baguette -->';
export const BAGUETTE_FOOTER_MARKER = '<!-- baguette-footer -->';

const LEGACY_FOOTER_RE = /\n\n---\n_[\s\S]*?_\s*$/;

function stripBaguetteFooter(text) {
  const idx = text.indexOf(BAGUETTE_FOOTER_MARKER);
  let content =
    idx >= 0 ? text.slice(0, idx).trimEnd() : text.replace(LEGACY_FOOTER_RE, '').trimEnd();
  return content.replace(/\n*---\s*$/, '').trimEnd();
}

export function splitPrBody(body) {
  const idx = (body ?? '').indexOf(BAGUETTE_DESCRIPTION_MARKER);
  if (idx < 0) {
    return { userPrefix: '', baguetteContent: unescapeGithubHashRefs(body ?? '') };
  }
  const userPrefix = body.slice(0, idx).trimEnd();
  const afterMarker = body.slice(idx + BAGUETTE_DESCRIPTION_MARKER.length).trimStart();
  const withoutDivider = afterMarker.replace(/^---\n+/, '');
  const baguetteContent = unescapeGithubHashRefs(stripBaguetteFooter(withoutDivider));
  return { userPrefix, baguetteContent };
}

export function buildSessionFooter(session, { previewUrl = null, usageLines = [] } = {}) {
  const lines = [];
  const links = [];
  if (previewUrl) links.push(`Preview: ${previewUrl}`);
  if (session?.id != null) links.push(`[Open Session](${PUBLIC_HOST}/sessions/${session.id})`);
  if (links.length) lines.push(links.join(' | '));
  if (usageLines?.length) lines.push(...usageLines);
  if (!lines.length) return '';

  const italicLines = lines.map((line) => `_${line}_`);
  return `\n\n---\n\n${BAGUETTE_FOOTER_MARKER}\n\n${italicLines.join('\n')}`;
}

export function buildPrBody(userPrefix, baguetteContent, footer = '') {
  const escapedBaguette = escapeGithubHashRefs(`${baguetteContent}${footer}`);
  const baguetteSection = `${BAGUETTE_DESCRIPTION_MARKER}\n---\n\n${escapedBaguette}`;
  return userPrefix ? `${userPrefix}\n\n${baguetteSection}` : baguetteSection;
}

/** Markdown image (`![alt](url)`), raw `<img>` / `<video>` tag. */
const EMBEDDED_IMAGE_RE = /!\[[^\]]*\]\([^)]+\)|<img\b|<video\b/i;

/**
 * GitHub may not render description images or videos (unreachable host, unresolved
 * `{{image:…}}` / `{{media:…}}` placeholder); the Baguette page always does.
 */
export function descriptionHasImage(markdown) {
  const text = markdown ?? '';
  return EMBEDDED_IMAGE_RE.test(text) || hasSessionImagePlaceholders(text);
}

export function baguetteDescriptionLink(sessionId) {
  return (
    `Media not showing? ` +
    `[Open the full description in Baguette](${PUBLIC_HOST}/session/${sessionId}/description)`
  );
}

/** Prepends the Baguette description link when the description embeds an image. */
export function withDescriptionLink(sessionId, baguetteContent) {
  if (!descriptionHasImage(baguetteContent)) return baguetteContent ?? '';
  return `${baguetteDescriptionLink(sessionId)}\n\n${baguetteContent}`;
}
