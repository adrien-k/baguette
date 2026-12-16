import { mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  globalSessionHomePath,
  sessionAgentEventsDir,
  sessionFilesDir,
  sessionHomeDir,
} from '../session-home.js';

let dataDir;

beforeEach(async () => {
  dataDir = path.join(
    os.tmpdir(),
    `baguette-session-home-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  await mkdir(dataDir, { recursive: true });
});

afterEach(async () => {
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

describe('sessionHomeDir', () => {
  it('uses global-sessions/<id> for global sessions even when session_path is repos', () => {
    const session = { id: 9, is_global: 1, session_path: 'repos' };
    expect(sessionHomeDir(session, dataDir)).toBe(path.join(dataDir, 'global-sessions', '9'));
    expect(globalSessionHomePath(session, dataDir)).toBe(
      path.join(dataDir, 'global-sessions', '9')
    );
    expect(sessionFilesDir(session, dataDir)).toBe(
      path.join(dataDir, 'global-sessions', '9', 'files')
    );
    expect(sessionAgentEventsDir(session, dataDir)).toBe(
      path.join(dataDir, 'global-sessions', '9', 'agent-events')
    );
  });

  it('uses the parent of a repos/.../sessions/<id>/worktree path', () => {
    const session = {
      id: 3,
      is_global: 0,
      session_path: 'repos/acme/sessions/abc/worktree',
    };
    const home = path.join(dataDir, 'repos', 'acme', 'sessions', 'abc');
    expect(sessionHomeDir(session, dataDir)).toBe(home);
    expect(sessionFilesDir(session, dataDir)).toBe(path.join(home, 'files'));
    expect(sessionAgentEventsDir(session, dataDir)).toBe(path.join(home, 'agent-events'));
  });

  it('uses global-sessions/<id> when the worktree is not the new session layout', () => {
    const session = { id: 4, session_path: '/tmp/some-worktree' };
    expect(sessionHomeDir(session, dataDir)).toBe(path.join(dataDir, 'global-sessions', '4'));
    expect(sessionFilesDir(session, dataDir)).toBe(
      path.join(dataDir, 'global-sessions', '4', 'files')
    );
    expect(sessionAgentEventsDir(session, dataDir)).toBe(
      path.join(dataDir, 'global-sessions', '4', 'agent-events')
    );
  });
});
