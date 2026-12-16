import { describe, it, expect } from 'vitest';
import {
  sessionImagePlaceholder,
  sessionMediaPlaceholder,
  findSessionImagePlaceholders,
  hasSessionImagePlaceholders,
  interpolateSessionImagePlaceholders,
  resolveSessionImagePlaceholders,
  splitSessionMediaPlaceholders,
  stripSessionImagePlaceholders,
  localSessionImageUrl,
  publicSessionImageUrl,
  sessionImageFileName,
  SESSION_IMAGE_MEDIA_TYPES,
  SESSION_MEDIA_TYPES,
  isSessionVideoMediaType,
  isPublicSessionMediaFilename,
} from '../session-images.js';

describe('shared/session-images', () => {
  it('builds placeholders from image slugs', () => {
    expect(sessionImagePlaceholder('abc-123')).toBe('{{image:abc-123}}');
    expect(sessionMediaPlaceholder('abc-123')).toBe('{{media:abc-123}}');
  });

  it('finds placeholders in first-occurrence order and dedupes them', () => {
    const text = 'start {{image:b}} middle {{media:a}} end {{image:b}}';
    expect(findSessionImagePlaceholders(text)).toEqual(['b', 'a']);
    expect(hasSessionImagePlaceholders('no images')).toBe(false);
    expect(hasSessionImagePlaceholders('an {{image:x}} here')).toBe(true);
    expect(hasSessionImagePlaceholders('an {{media:x}} here')).toBe(true);
  });

  it('interpolates resolvable placeholders and keeps unresolvable ones', () => {
    const text = 'A: {{image:a}}\nB: {{image:b}}\nC: {{image:c}}';
    const out = interpolateSessionImagePlaceholders(text, (id) => {
      if (id === 'a')
        return { url: 'https://github.com/user-attachments/assets/a1', alt_text: 'before' };
      if (id === 'b') return { url: '/api/session-media/22/file', alt_text: '' };
      return null;
    });
    expect(out).toBe(
      'A: ![before](https://github.com/user-attachments/assets/a1)\nB: ![image](/api/session-media/22/file)\nC: {{image:c}}'
    );
  });

  it('interpolates video placeholders as HTML video tags', () => {
    const out = interpolateSessionImagePlaceholders('See {{media:clip}}', (id) => {
      if (id === 'clip') {
        return {
          url: '/api/session-media/9/file',
          alt_text: 'demo',
          media_type: 'video/mp4',
        };
      }
      return null;
    });
    expect(out).toBe(
      'See <video src="/api/session-media/9/file" controls playsinline title="demo"></video>'
    );
  });

  it('splits text and media placeholders', () => {
    expect(splitSessionMediaPlaceholders('Hi {{media:a}} there {{image:b}}')).toEqual([
      { type: 'text', text: 'Hi ' },
      { type: 'media', slug: 'a', raw: '{{media:a}}' },
      { type: 'text', text: ' there ' },
      { type: 'media', slug: 'b', raw: '{{image:b}}' },
    ]);
  });

  it('interpolates empty text safely', () => {
    expect(interpolateSessionImagePlaceholders('', () => null)).toBe('');
    expect(stripSessionImagePlaceholders(undefined)).toBe('');
  });

  it('resolves placeholders from session_images rows with github_url or local URL', () => {
    const rows = [
      { id: 10, image_slug: 'local-only', alt_text: 'local shot', github_url: null },
      {
        id: 11,
        image_slug: 'attached',
        alt_text: 'gh shot',
        github_url: 'https://github.com/user-attachments/assets/gh1',
      },
    ];
    expect(
      resolveSessionImagePlaceholders(
        'One:\n{{image:local-only}}\nTwo:\n{{image:attached}}\nMissing:\n{{image:nope}}',
        rows,
        'https://bag.example.com'
      )
    ).toBe(
      'One:\n![local shot](https://bag.example.com/api/session-media/10/file)\n' +
        'Two:\n![gh shot](https://github.com/user-attachments/assets/gh1)\n' +
        'Missing:\n{{image:nope}}'
    );
  });

  it('strips placeholders for plain-text contexts', () => {
    expect(stripSessionImagePlaceholders('Summary\n\n{{image:x}}\n\nFooter')).toBe(
      'Summary\n\n\n\nFooter'
    );
  });

  it('builds the authenticated session image URL from a row', () => {
    const row = { id: 42, image_slug: 'abc', file_ext: '.png' };
    expect(localSessionImageUrl(row)).toBe('/api/session-media/42/file');
    expect(localSessionImageUrl(row, 'https://bag.example.com/')).toBe(
      'https://bag.example.com/api/session-media/42/file'
    );
    expect(sessionImageFileName('abc', '.png')).toBe('abc.png');
  });

  it('builds the public image URL from a row', () => {
    const row = { image_slug: 'abc', file_ext: '.png' };
    expect(publicSessionImageUrl(row)).toBe('/api/media/abc.png');
    expect(publicSessionImageUrl(row, 'https://bag.example.com/')).toBe(
      'https://bag.example.com/api/media/abc.png'
    );
  });

  it('maps all attachable media types to extensions', () => {
    expect(Object.keys(SESSION_IMAGE_MEDIA_TYPES).sort()).toEqual([
      'image/gif',
      'image/jpeg',
      'image/png',
      'image/webp',
    ]);
    expect(Object.values(SESSION_IMAGE_MEDIA_TYPES)).toEqual(['.png', '.jpg', '.gif', '.webp']);
    expect(SESSION_MEDIA_TYPES['video/mp4']).toBe('.mp4');
    expect(isSessionVideoMediaType('video/webm')).toBe(true);
    expect(isSessionVideoMediaType('image/png')).toBe(false);
  });

  it('accepts known public media filenames including .mp4', () => {
    expect(isPublicSessionMediaFilename('abc-123.png')).toBe(true);
    expect(isPublicSessionMediaFilename('abc-123.mp4')).toBe(true);
    expect(isPublicSessionMediaFilename('abc-123.webm')).toBe(true);
    expect(isPublicSessionMediaFilename('no-extension')).toBe(false);
    expect(isPublicSessionMediaFilename('.hidden.png')).toBe(false);
    expect(isPublicSessionMediaFilename('a.xyz')).toBe(false);
  });
});
