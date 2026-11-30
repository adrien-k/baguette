import fs from 'node:fs/promises';
import path from 'node:path';
import { REPOS_DIR, resolveDataDirRelativePath } from '../config.js';
import logger from '../logger.js';
import { isGlobalSession } from '../../shared/session-scope.js';
import { resolveAllowedReposForSession } from './mcp/lib/integration-repo-access.js';

const INTEGRATION_WORKSPACES_DIR = 'integration-workspaces';

/** Relative path (from `DATA_DIR`) for a restricted integration session's symlink workspace. */
export function integrationWorkspaceRelativePath(shortId) {
  return path.posix.join(INTEGRATION_WORKSPACES_DIR, String(shortId));
}

function repoFolderName(repo) {
  const raw = repo?.stripped_name || String(repo?.full_name || '').replace(/\//g, '-');
  if (!raw || raw === '.' || raw === '..' || raw.includes('/') || raw.includes('\\')) {
    return null;
  }
  return raw;
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function ensureRepoSymlink(workspaceDir, linkPath, targetPath) {
  let existingStat = null;
  try {
    existingStat = await fs.lstat(linkPath);
  } catch {
    existingStat = null;
  }

  if (existingStat?.isSymbolicLink()) {
    try {
      const currentTarget = await fs.readlink(linkPath);
      if (path.resolve(workspaceDir, currentTarget) === path.resolve(targetPath)) {
        return;
      }
    } catch {
      // Fall through to recreate the symlink.
    }
  }

  if (existingStat) {
    await fs.rm(linkPath, { recursive: true, force: true });
  }

  await fs.symlink(targetPath, linkPath, 'dir');
}

/**
 * Sync the on-disk shell workspace for a global integration session.
 *
 * Unrestricted integrations (`allowed_repo_ids` is null/omitted) use the shared
 * `repos` directory. Restricted integrations get an isolated directory under
 * `<DATA_DIR>/integration-workspaces/<short_id>` containing symlinks only to the
 * allowed repositories that currently exist on disk (or an empty directory when
 * `allowed_repo_ids` is `[]`).
 */
export async function syncIntegrationSessionWorkspace(db, session) {
  if (!isGlobalSession(session) || session?.integration_id == null) {
    return { restricted: false, relativePath: 'repos', absolutePath: REPOS_DIR };
  }

  const allowedRepos = await resolveAllowedReposForSession(db, session);
  if (allowedRepos === null) {
    await removeIntegrationSessionWorkspace(session);
    return { restricted: false, relativePath: 'repos', absolutePath: REPOS_DIR };
  }

  const workspaceKey = session.short_id || String(session.id);
  const relativePath = integrationWorkspaceRelativePath(workspaceKey);
  const absolutePath = resolveDataDirRelativePath(relativePath);

  await fs.mkdir(absolutePath, { recursive: true });

  const desiredTargets = new Map();
  for (const repo of allowedRepos) {
    const folderName = repoFolderName(repo);
    if (!folderName) continue;
    desiredTargets.set(folderName, path.join(REPOS_DIR, folderName));
  }

  const existingEntries = await fs.readdir(absolutePath, { withFileTypes: true });
  for (const entry of existingEntries) {
    if (!desiredTargets.has(entry.name)) {
      await fs.rm(path.join(absolutePath, entry.name), { recursive: true, force: true });
    }
  }

  for (const [folderName, targetPath] of desiredTargets) {
    const linkPath = path.join(absolutePath, folderName);
    if (!(await pathExists(targetPath))) {
      await fs.rm(linkPath, { recursive: true, force: true });
      continue;
    }
    await ensureRepoSymlink(absolutePath, linkPath, targetPath);
  }

  return {
    restricted: true,
    relativePath,
    absolutePath,
    allowedRepos,
  };
}

/** Best-effort removal of a session's isolated integration workspace directory. */
export async function removeIntegrationSessionWorkspace(session) {
  const rel = session?.session_path;
  if (typeof rel !== 'string' || !rel.startsWith(`${INTEGRATION_WORKSPACES_DIR}/`)) {
    return;
  }

  const root = path.resolve(resolveDataDirRelativePath(INTEGRATION_WORKSPACES_DIR));
  const target = path.resolve(resolveDataDirRelativePath(rel));
  if (!target.startsWith(`${root}${path.sep}`)) {
    return;
  }

  try {
    await fs.rm(target, { recursive: true, force: true });
  } catch (err) {
    logger.warn(
      { err: err?.message, sessionId: session?.id, workspacePath: target },
      'Failed to remove integration session workspace'
    );
  }
}
