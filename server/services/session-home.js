import path from 'node:path';
import { DATA_DIR, resolveDataDirRelativePath } from '../config.js';
import { isGlobalSession } from '../../shared/session-scope.js';

export const GLOBAL_SESSIONS_DIRNAME = 'global-sessions';
export const SESSION_FILES_SUBDIR = 'files';
export const SESSION_AGENT_EVENTS_SUBDIR = 'agent-events';

function resolveStoredPath(storedPath, dataDir) {
  if (storedPath == null || storedPath === '') return null;
  if (dataDir === DATA_DIR) {
    return resolveDataDirRelativePath(storedPath);
  }
  return path.isAbsolute(storedPath) ? storedPath : path.join(dataDir, storedPath);
}

/** True when `session_path` is a shared cwd, not this session's home. */
export function isSharedGlobalCwd(sessionPath) {
  const posix = String(sessionPath ?? '')
    .trim()
    .replace(/\\/g, '/');
  if (!posix) return false;
  return posix === 'repos' || posix.startsWith('integration-workspaces/');
}

export function globalSessionHomePath(session, dataDir = DATA_DIR) {
  const id = session?.id != null ? String(session.id) : 'unknown';
  return path.join(dataDir, GLOBAL_SESSIONS_DIRNAME, id);
}

function isRepoSessionWorktreePath(resolved, dataDir) {
  const rel = path.relative(path.resolve(dataDir), resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep).filter((part) => part !== '');
  return (
    parts.length === 5 && parts[0] === 'repos' && parts[2] === 'sessions' && parts[4] === 'worktree'
  );
}

/**
 * Disposable per-session directory (parent of worktree / workspace).
 * Repo sessions with a `…/sessions/<id>/worktree` checkout use that parent;
 * every other session with an id uses `global-sessions/<id>`.
 */
export function sessionHomeDir(session, dataDir = DATA_DIR) {
  if (!session || session.id == null) return null;
  if (isGlobalSession(session) || isSharedGlobalCwd(session.session_path)) {
    return globalSessionHomePath(session, dataDir);
  }
  const absolute = resolveStoredPath(session.session_path, dataDir);
  if (absolute) {
    const resolved = path.resolve(absolute);
    if (isRepoSessionWorktreePath(resolved, dataDir)) {
      return path.dirname(resolved);
    }
  }
  return globalSessionHomePath(session, dataDir);
}

export function sessionFilesDir(session, dataDir = DATA_DIR) {
  const home = sessionHomeDir(session, dataDir);
  if (!home) return null;
  return path.join(home, SESSION_FILES_SUBDIR);
}

export function sessionAgentEventsDir(session, dataDir = DATA_DIR) {
  const home = sessionHomeDir(session, dataDir);
  if (!home) return null;
  return path.join(home, SESSION_AGENT_EVENTS_SUBDIR);
}

export function sessionFileDiskPath(session, fileSlug, dataDir = DATA_DIR) {
  const dir = sessionFilesDir(session, dataDir);
  if (!dir) return null;
  return path.join(dir, String(fileSlug));
}
