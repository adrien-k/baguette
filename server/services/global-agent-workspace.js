import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../config.js';

/**
 * Private empty directory for a global session's agent process.
 * Not the shared repos tree — the model must not have a checkout as its cwd.
 * @param {{ id?: number | string | null }} session
 */
export function globalAgentWorkspacePath(session) {
  const id = session?.id != null ? String(session.id) : 'unknown';
  return path.join(DATA_DIR, 'global-sessions', id, 'workspace');
}

/** @param {{ id?: number | string | null }} session */
export function ensureGlobalAgentWorkspace(session) {
  const dir = globalAgentWorkspacePath(session);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
