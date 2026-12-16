import { describe, it, expect } from 'vitest';
import {
  contentBlocksFromLineDraft,
  createFileReferenceBlock,
  expandUserContentForAgent,
  extractUserTextFromUserPayload,
  normalizeUserMessageForAgentSdk,
} from '../user-message-content.js';

describe('user-message-content', () => {
  it('extractUserTextFromUserPayload expands stored diff-line content arrays', () => {
    const stored = {
      type: 'user',
      content: [
        {
          type: 'file_reference',
          path: 'client/src/Foo.tsx',
          line: 4,
          change: 'removed',
        },
        { type: 'text', text: 'Do you see this?' },
      ],
    };
    expect(extractUserTextFromUserPayload(stored)).toBe(
      '@client/src/Foo.tsx:4 change: removed\n\nDo you see this?'
    );
  });

  it('formats file_reference for agents', () => {
    expect(createFileReferenceBlock('src/a.js', 12)).toEqual({
      type: 'file_reference',
      path: 'src/a.js',
      line: 12,
    });
    expect(expandUserContentForAgent([createFileReferenceBlock('src/a.js', 12)])).toBe(
      '@src/a.js:12'
    );
    expect(
      expandUserContentForAgent([
        createFileReferenceBlock('src/a.js', 12, {
          short_sha: 'abc1234',
          change: 'removed',
        }),
      ])
    ).toBe('@src/a.js:12 commit: abc1234 change: removed');
  });

  it('expands session_file blocks into an MCP notice for agents', () => {
    const files = [
      {
        type: 'session_file',
        session_file_id: 12,
        filename: 'notes.pdf',
        mime_type: 'application/pdf',
        size_bytes: 1200,
      },
    ];
    const text = expandUserContentForAgent([{ type: 'text', text: 'Please read this' }, ...files]);
    expect(text).toContain('Please read this');
    expect(text).toContain('session file id 12');
    expect(text).toContain('notes.pdf');
    expect(text).toContain('ListSessionFiles');
    expect(text).toContain('ReadSessionFile');
  });

  it('replaces session_file blocks with a text notice for Claude', () => {
    const parsed = {
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'See file' },
          {
            type: 'session_file',
            session_file_id: 3,
            filename: 'a.txt',
            mime_type: 'text/plain',
            size_bytes: 4,
          },
        ],
      },
    };
    const out = normalizeUserMessageForAgentSdk(parsed);
    expect(out.message.content[0]).toEqual({ type: 'text', text: 'See file' });
    expect(out.message.content[1].type).toBe('text');
    expect(out.message.content[1].text).toContain('session file id 3');
  });

  it('normalizes file_reference in user messages for Claude', () => {
    const parsed = {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Check this' }, createFileReferenceBlock('lib/x.ts', 3)],
      },
    };
    const out = normalizeUserMessageForAgentSdk(parsed);
    expect(out.message.content).toEqual([
      { type: 'text', text: 'Check this' },
      { type: 'text', text: '@lib/x.ts:3' },
    ]);
  });

  it('builds line-comment content from a preloaded draft', () => {
    expect(contentBlocksFromLineDraft('@src/a.js:12', { path: 'src/a.js', line: 12 })).toEqual([
      createFileReferenceBlock('src/a.js', 12),
    ]);
    expect(
      contentBlocksFromLineDraft('@src/a.js:12  please fix', { path: 'src/a.js', line: 12 })
    ).toEqual([createFileReferenceBlock('src/a.js', 12), { type: 'text', text: 'please fix' }]);
    expect(
      contentBlocksFromLineDraft('@src/a.js:12 commit: deadbeef change: added extra', {
        path: 'src/a.js',
        line: 12,
        short_sha: 'deadbeef',
        change: 'added',
      })
    ).toEqual([
      createFileReferenceBlock('src/a.js', 12, { short_sha: 'deadbeef', change: 'added' }),
      { type: 'text', text: 'extra' },
    ]);
  });
});
