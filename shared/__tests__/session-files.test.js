import { describe, it, expect } from 'vitest';
import { createSessionFileContentBlock, sessionFileIdsFromUserPayload } from '../session-files.js';

describe('session file content blocks', () => {
  it('builds a session_file block from a stored row', () => {
    expect(
      createSessionFileContentBlock({
        id: 8,
        filename: 'notes.pdf',
        mime_type: 'application/pdf',
        size_bytes: 2048,
      })
    ).toEqual({
      type: 'session_file',
      session_file_id: 8,
      filename: 'notes.pdf',
      mime_type: 'application/pdf',
      size_bytes: 2048,
    });
  });

  it('collects unique session file ids from typed and legacy payloads', () => {
    const file = { type: 'session_file', session_file_id: 8, filename: 'a.txt' };
    expect(
      sessionFileIdsFromUserPayload({
        type: 'user',
        content: [{ type: 'text', text: 'hi' }, file, file],
      })
    ).toEqual([8]);
    expect(
      sessionFileIdsFromUserPayload({
        type: 'user',
        message: { role: 'user', content: [file] },
      })
    ).toEqual([8]);
  });
});
