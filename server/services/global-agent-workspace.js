import fs from 'fs';
import path from 'path';
import { globalSessionHomePath } from './session-home.js';

/**
 * Private empty directory for a global session's agent process.
 * Not the shared repos tree — the model must not have a checkout as its cwd.
 * @param {{ id?: number | string | null }} session
 */
export function globalAgentWorkspacePath(session) {
  return path.join(globalSessionHomePath(session), 'workspace');
}

/** @param {{ id?: number | string | null }} session */
export function ensureGlobalAgentWorkspace(session) {
  const dir = globalAgentWorkspacePath(session);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** @param {{ id?: number | string | null, is_global?: unknown }} session */
export async function removeGlobalSessionHome(session) {
  if (session?.id == null) return;
  await fs.promises.rm(globalSessionHomePath(session), { recursive: true, force: true });
}
