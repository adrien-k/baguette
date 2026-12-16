import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import { ok, fail } from '../lib/result.js';
import {
  SESSION_MEDIA_TYPES,
  MAX_SESSION_MEDIA_BYTES,
  isSessionVideoMediaType,
  localSessionImageUrl,
  sessionMediaPlaceholder,
} from '../../../../shared/session-images.js';

const EXT_MEDIA = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

const MEDIA_TYPE_ENUM = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
];

function normalizeAltText(rawAltText) {
  return String(rawAltText ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function supportedExtList() {
  return Object.keys(EXT_MEDIA).join(' ');
}

/** Resolves the handler input to bytes + media type (path inside the worktree or base64). */
async function resolveMediaBytes({ filePath, base64, mediaType }, worktreeRoot) {
  if (filePath) {
    const absPath = path.resolve(worktreeRoot, filePath);
    if (!absPath.startsWith(worktreeRoot + path.sep) && absPath !== worktreeRoot) {
      return { error: fail('filePath must be within the worktree') };
    }
    const ext = path.extname(absPath).toLowerCase();
    const mediaTypeFromExt = EXT_MEDIA[ext];
    if (!mediaTypeFromExt) {
      return {
        error: fail(`Unsupported media extension: ${ext}. Supported: ${supportedExtList()}`),
      };
    }
    let bytes;
    try {
      bytes = await fs.promises.readFile(absPath);
    } catch {
      return { error: fail(`Could not read file: ${filePath}`) };
    }
    return { bytes, mediaType: mediaTypeFromExt };
  }

  if (base64 && mediaType) {
    if (!SESSION_MEDIA_TYPES[mediaType])
      return { error: fail(`Unsupported mediaType: ${mediaType}`) };
    return { bytes: Buffer.from(base64, 'base64'), mediaType };
  }

  return { error: fail('Provide either filePath or base64 + mediaType') };
}

export function createSaveMediaTool(ctx) {
  const { getSession, app, absoluteSessionPath } = ctx;
  return {
    name: 'SaveMedia',
    description:
      'Save an image or video for this session (Files tab) and return a {{media:<id>}} ' +
      'placeholder. Provide either filePath (a path relative to the worktree root, e.g. a ' +
      'screenshot or screen recording) or base64 + mediaType for raw bytes. Supported images: ' +
      'png, jpeg, gif, webp. Supported videos: mp4, webm, mov. Embed the returned placeholder ' +
      'in the description passed to UpdateSession or directly in your own chat messages: ' +
      'Baguette renders it as a clickable thumbnail in chat. Images also resolve in the PR ' +
      'body when the description syncs (a GitHub-hosted asset URL when attach is enabled, a ' +
      'public URL otherwise). Prefer filePath over base64, especially for video.',
    schema: {
      filePath: z
        .string()
        .optional()
        .describe('Path to the image or video file, relative to the worktree root'),
      base64: z
        .string()
        .optional()
        .describe('Base64-encoded media data (required when filePath is omitted)'),
      mediaType: z
        .enum(MEDIA_TYPE_ENUM)
        .optional()
        .describe('MIME type of the file (required when using base64)'),
      altText: z.string().optional().describe('Alt text / caption for the rendered media'),
    },
    handler: async ({ filePath, base64, mediaType, altText }) => {
      const session = await getSession();
      if (!session?.repo_id && !session?.repo_full_name) {
        return fail('Media can only be attached by repository sessions.');
      }

      const resolved = await resolveMediaBytes(
        { filePath, base64, mediaType },
        absoluteSessionPath
      );
      if (resolved.error) return resolved.error;
      const { bytes, mediaType: resolvedMediaType } = resolved;
      if (bytes.length === 0) {
        return fail('File is empty.');
      }
      if (bytes.length > MAX_SESSION_MEDIA_BYTES) {
        return fail(
          `File is too large (${(bytes.length / 1024 / 1024).toFixed(1)} MB, max 64 MB). ` +
            'Prefer saving files from the worktree (a file on disk, not base64).'
        );
      }

      let row;
      try {
        row = await app.service('session-images').create(
          {
            session_id: session.id,
            media_type: resolvedMediaType,
            bytes,
            alt_text: normalizeAltText(altText),
          },
          { provider: undefined, user: { id: session.user_id } }
        );
      } catch (err) {
        return fail(`Could not store the file: ${err?.message ?? err}`);
      }

      const placeholder = sessionMediaPlaceholder(row.image_slug);
      const kind = isSessionVideoMediaType(row.media_type) ? 'video' : 'image';
      return ok({
        media_id: row.image_slug,
        image_id: row.image_slug,
        kind,
        media_type: row.media_type,
        placeholder,
        markdown: placeholder,
        alt_text: row.alt_text,
        url: localSessionImageUrl(row),
      });
    },
  };
}
