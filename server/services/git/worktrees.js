import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { REPOS_DIR, resolveDataDirRelativePath, resolveRepoPath } from '../../config.js';
import { gitHubOriginFromFullName } from '../../../shared/repo-origin.js';
import { gitWithAuth, lfsAvailable, normalizeGitAuth } from './git-cli.js';

const execFileAsync = promisify(execFile);

function repoUrl(repoFullName) {
  const url = gitHubOriginFromFullName(repoFullName);
  if (!url) throw new Error(`Not a GitHub repository full name: ${repoFullName}`);
  return url;
}

function cloneRemoteUrl(repo) {
  return repoUrl(repo.full_name);
}

/** Alphanumeric and dashes only, for directory names. Stored on repo record. */
export function toStrippedName(fullName) {
  return (
    fullName
      .replace(/\//g, '-')
      .replace(/[^a-zA-Z0-9-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'repo'
  );
}

/** Base directory for all repo data (worktrees, main clone): `<REPOS_DIR>/<stripped>/` */
function repoDirPath(strippedName) {
  return path.join(REPOS_DIR, strippedName);
}

function mainRepoPathForStripped(strippedName) {
  return path.join(repoDirPath(strippedName), 'main');
}

/**
 * Ensures the main repo clone exists on disk (`repos/<stripped>/main`, full checkout).
 * If already cloned, returns the path immediately. Otherwise clones from the remote.
 *
 * @param {object} repo - { full_name, stripped_name, repo_path?, origin?, access_mode? }
 * @param {string | null | { mode?: string, token?: string, userId?: number }} tokenOrAuth
 *   String token / null keeps GitHub HTTPS / local behavior.
 */
export async function ensureMainClone(repo, tokenOrAuth) {
  const auth = normalizeGitAuth(tokenOrAuth);
  const mainRepoPath = resolveRepoPath(repo) ?? mainRepoPathForStripped(repo.stripped_name);

  try {
    await fs.promises.access(mainRepoPath);
    return mainRepoPath;
  } catch {
    /* clone not present yet */
  }

  await fs.promises.mkdir(path.dirname(mainRepoPath), { recursive: true });
  try {
    await fs.promises.rm(mainRepoPath, { recursive: true, force: true });
  } catch {
    /* path may not exist */
  }
  await gitWithAuth(auth, ['clone', cloneRemoteUrl(repo), mainRepoPath], {
    stdio: 'pipe',
  });
  if (await lfsAvailable()) {
    try {
      await gitWithAuth(auth, ['lfs', 'fetch', '--all'], { cwd: mainRepoPath, stdio: 'pipe' });
    } catch {
      /* repo may not use LFS */
    }
  }
  return mainRepoPath;
}

/**
 * Initialize a brand-new local git repo with an empty initial commit.
 * Returns the repo path (same convention as repo_path).
 */
export async function initLocalRepo(strippedName) {
  const repoPath = mainRepoPathForStripped(strippedName);
  await fs.promises.mkdir(repoPath, { recursive: true });
  await execFileAsync('git', ['init', '-b', 'main', repoPath], { stdio: 'pipe' });
  await execFileAsync('git', ['-C', repoPath, 'commit', '--allow-empty', '-m', 'Initial commit'], {
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Baguette',
      GIT_AUTHOR_EMAIL: 'baguette@localhost',
      GIT_COMMITTER_NAME: 'Baguette',
      GIT_COMMITTER_EMAIL: 'baguette@localhost',
    },
  });
  return repoPath;
}

/**
 * Clone an existing local git repo (non-bare) into REPOS_DIR for use as a session source.
 * Returns the repo path.
 */
export async function ensureLocalClone(localPath, strippedName) {
  const repoPath = mainRepoPathForStripped(strippedName);
  try {
    await fs.promises.access(repoPath);
    return repoPath;
  } catch {
    /* not cloned yet */
  }
  await fs.promises.mkdir(path.dirname(repoPath), { recursive: true });
  await execFileAsync('git', ['clone', localPath, repoPath], { stdio: 'pipe' });
  return repoPath;
}

/**
 * Local branch name unique to this worktree so Git will allow another session
 * to keep `intendedBranch` checked out (or share the same remote head).
 */
export function uniqueLocalBranch(intendedBranch, shortId) {
  if (!intendedBranch) return intendedBranch;
  if (!shortId) return intendedBranch;
  const suffix = `-${shortId}`;
  if (intendedBranch.endsWith(suffix)) return intendedBranch;
  return `${intendedBranch}${suffix}`;
}

/** True when `git fetch origin <branch>` failed because the ref is not on the remote (local may still exist). */
export function isMissingRemoteRefError(err) {
  const msg = err?.stderr?.toString() ?? err?.message ?? '';
  return (
    msg.includes('No such remote') ||
    msg.includes('does not appear to be a git repository') ||
    msg.includes("couldn't find remote ref") ||
    msg.includes('could not find remote ref')
  );
}

export async function trySetBranchUpstream(worktreePath, localBranch, remoteBranch) {
  if (!worktreePath || !localBranch || !remoteBranch) return;
  try {
    await execFileAsync(
      'git',
      ['branch', '--set-upstream-to', `origin/${remoteBranch}`, localBranch],
      { cwd: worktreePath, stdio: 'pipe' }
    );
  } catch {
    /* origin/<remoteBranch> may not exist yet */
  }
}

/** True when `worktreePath` is already a linked git worktree (not merely an existing directory). */
async function isLinkedWorktree(worktreePath) {
  try {
    const dotGit = await fs.promises.readFile(path.join(worktreePath, '.git'), 'utf8');
    if (!dotGit.trimStart().startsWith('gitdir:')) return false;
    const gitdir = dotGit.trim().slice('gitdir:'.length).trim();
    await fs.promises.access(gitdir);
    return true;
  } catch {
    return false;
  }
}

async function subagentWorktreeHeadAtBranch(worktreeAbsPath, localBranch, commitSha) {
  try {
    const { stdout: branchStdout } = await execFileAsync(
      'git',
      ['-C', worktreeAbsPath, 'rev-parse', '--abbrev-ref', 'HEAD'],
      { stdio: 'pipe' }
    );
    const branch = branchStdout.trim();
    if (branch !== localBranch) return false;
    const { stdout: headStdout } = await execFileAsync(
      'git',
      ['-C', worktreeAbsPath, 'rev-parse', 'HEAD'],
      { stdio: 'pipe' }
    );
    return headStdout.trim() === commitSha;
  } catch {
    return false;
  }
}

async function ensureLocalBranchAtCommit(mainRepoPath, localBranch, commitSha) {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--verify', `refs/heads/${localBranch}`],
      { cwd: mainRepoPath, stdio: 'pipe' }
    );
    if (stdout.trim() === commitSha) return true;
    await deleteLocalGitBranchBestEffort(mainRepoPath, localBranch);
    try {
      const { stdout: after } = await execFileAsync(
        'git',
        ['rev-parse', '--verify', `refs/heads/${localBranch}`],
        { cwd: mainRepoPath, stdio: 'pipe' }
      );
      if (after.trim() === commitSha) return true;
      throw new Error(
        `createSubagentGitWorktree: branch ${localBranch} exists at ${after.trim()} but expected ${commitSha}`
      );
    } catch (err) {
      if (err?.message?.startsWith('createSubagentGitWorktree:')) throw err;
      /* branch removed — worktree add -b will recreate */
    }
  } catch (err) {
    if (err?.message?.startsWith('createSubagentGitWorktree:')) throw err;
    /* branch does not exist yet */
  }
  return false;
}

/** @param {{ baseBranch?: string, detach?: boolean, localBranch?: string }} [opts] — `detach` defaults to true (false checks out `branch` in the new worktree). `localBranch` creates a unique local ref instead of checking out `branch`. */
export async function createWorktree(repo, branch, worktreeId, token, opts = {}) {
  const { baseBranch, detach = true, localBranch = null } = opts;
  const mainRepoPath = resolveRepoPath(repo);
  if (!mainRepoPath) {
    throw new Error(`Repository "${repo?.full_name ?? repo?.stripped_name}" has no repo_path`);
  }
  const worktreePath = path.join(REPOS_DIR, repo.stripped_name, 'sessions', worktreeId, 'worktree');
  await fs.promises.mkdir(path.dirname(worktreePath), { recursive: true });

  // Fetch into a session-unique temp ref to:
  // 1. Avoid "refusing to fetch into branch checked out at ..." — the temp ref is never
  //    checked out in any worktree so git never blocks the fetch.
  // 2. Capture the exact remote SHA so we can update the (potentially stale) local branch ref.
  const tempRef = `refs/baguette-fetch/${worktreeId}`;
  try {
    await gitWithAuth(token, ['fetch', 'origin', `+${branch}:${tempRef}`], {
      cwd: mainRepoPath,
      stdio: 'pipe',
    });
  } catch (err) {
    if (!isMissingRemoteRefError(err)) throw err;
    // No origin or branch never pushed — use existing local branch ref as-is
  }
  // Sync the local branch ref to the fetched commit so new worktrees start from the latest
  // remote commit rather than the stale commit from when the main clone was created.
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', tempRef], {
      cwd: mainRepoPath,
      stdio: 'pipe',
    });
    await execFileAsync('git', ['update-ref', `refs/heads/${branch}`, stdout.trim()], {
      cwd: mainRepoPath,
      stdio: 'pipe',
    });
  } catch {
    /* fall back to existing local ref */
  }
  // Clean up temp ref (best-effort)
  try {
    await execFileAsync('git', ['update-ref', '-d', tempRef], { cwd: mainRepoPath, stdio: 'pipe' });
  } catch {
    /* ignore */
  }

  // Also fetch the base branch so origin/<baseBranch> is up to date for merge-base diffs
  if (baseBranch && baseBranch !== branch) {
    try {
      await gitWithAuth(
        token,
        ['fetch', 'origin', `+${baseBranch}:refs/remotes/origin/${baseBranch}`],
        { cwd: mainRepoPath, stdio: 'pipe' }
      );
    } catch {
      /* local repo with no remote — skip */
    }
  }

  if (await lfsAvailable()) {
    try {
      await gitWithAuth(token, ['lfs', 'fetch', 'origin', branch], {
        cwd: mainRepoPath,
        stdio: 'pipe',
      });
    } catch {
      /* repo may not use LFS */
    }
  }

  if (!(await isLinkedWorktree(worktreePath))) {
    try {
      await fs.promises.rm(worktreePath, { recursive: true, force: true });
    } catch {
      /* path may not exist yet */
    }
    let addArgs;
    if (localBranch) {
      addArgs = ['worktree', 'add', '-B', localBranch, worktreePath, branch];
    } else if (detach) {
      addArgs = ['worktree', 'add', '--detach', worktreePath, branch];
    } else {
      addArgs = ['worktree', 'add', worktreePath, branch];
    }
    await execFileAsync('git', addArgs, {
      cwd: mainRepoPath,
      stdio: 'pipe',
    });
  }

  if (localBranch) {
    await trySetBranchUpstream(worktreePath, localBranch, branch);
  }

  if (await lfsAvailable()) {
    try {
      await execFileAsync('git', ['lfs', 'checkout'], { cwd: worktreePath, stdio: 'pipe' });
    } catch {
      /* ignore */
    }
  }

  return { worktreePath };
}

/** Resolve the on-disk worktree path from the DB row, or from repo + short_id when still provisioning. */
export function resolveSessionWorktreePath(session, repo) {
  const fromDb = resolveDataDirRelativePath(session?.session_path);
  if (fromDb) return fromDb;
  const stripped = repo?.stripped_name || (repo?.full_name ? toStrippedName(repo.full_name) : null);
  if (session?.short_id && stripped) {
    return path.join(REPOS_DIR, stripped, 'sessions', session.short_id, 'worktree');
  }
  return null;
}

async function tryDeleteUniqueLocalBranch(mainRepoPath, session) {
  const localBranch = session?.local_branch;
  const remoteBranch = session?.remote_branch;
  if (!mainRepoPath || !localBranch || !remoteBranch || localBranch === remoteBranch) return;
  try {
    await execFileAsync('git', ['branch', '-D', localBranch], {
      cwd: mainRepoPath,
      stdio: 'pipe',
    });
  } catch {
    /* missing ref or still checked out — archive must not fail */
  }
}

function assertWorktreeCleanupPathConfinement(cleanupPath) {
  const resolvedReposDir = path.resolve(REPOS_DIR);
  const resolvedCleanup = path.resolve(cleanupPath);
  if (!resolvedCleanup.startsWith(resolvedReposDir + path.sep)) {
    throw new Error(`Refusing to remove worktree outside REPOS_DIR: ${cleanupPath}`);
  }
  const rel = resolvedCleanup.slice(resolvedReposDir.length + 1);
  const segments = rel.split(path.sep).filter(Boolean);
  const sessionsIdx = segments.indexOf('sessions');
  if (sessionsIdx <= 0 || sessionsIdx >= segments.length - 1) {
    throw new Error(`Refusing to remove worktree outside sessions directory: ${cleanupPath}`);
  }
}

/**
 * @param {{ keepLocalBranch?: boolean }} [options]
 *   When archiving, pass `keepLocalBranch: true` so restore can recreate the worktree from the
 *   session-specific local ref.
 */
export async function removeWorktree(session, repo, options = {}) {
  const keepLocalBranch = !!options.keepLocalBranch;
  // Global sessions use the shared REPOS_DIR as cwd — never delete it.
  if (session?.is_global) return;
  const absoluteWorktreePath = resolveSessionWorktreePath(session, repo);
  const maybeDeleteUnique = async () => {
    if (!keepLocalBranch) {
      await tryDeleteUniqueLocalBranch(resolveRepoPath(repo), session);
    }
  };
  if (!absoluteWorktreePath) {
    await maybeDeleteUnique();
    return;
  }

  // New structure: worktree lives at .../sessions/<id>/worktree — clean the whole session dir.
  const isNewStructure = path.basename(absoluteWorktreePath) === 'worktree';
  const cleanupPath = isNewStructure ? path.dirname(absoluteWorktreePath) : absoluteWorktreePath;
  assertWorktreeCleanupPathConfinement(cleanupPath);

  try {
    await fs.promises.access(absoluteWorktreePath);
  } catch {
    await maybeDeleteUnique();
    return;
  }

  const mainRepoPath = resolveRepoPath(repo);
  if (mainRepoPath) {
    try {
      await fs.promises.access(mainRepoPath);
      await execFileAsync('git', ['worktree', 'remove', '--force', absoluteWorktreePath], {
        cwd: mainRepoPath,
        stdio: 'pipe',
      });
      if (isNewStructure) {
        await fs.promises.rm(cleanupPath, { recursive: true, force: true });
      }
      await maybeDeleteUnique();
      return;
    } catch {
      /* fall through to rm below */
    }
  }
  await fs.promises.rm(cleanupPath, { recursive: true, force: true });
  await maybeDeleteUnique();
}

/**
 * Add a subagent isolated worktree at an exact commit (no fetch, no upstream).
 * Run from the main repo clone; `commitSha` is typically the session worktree HEAD.
 */
export async function createSubagentGitWorktree(
  mainRepoPath,
  localBranch,
  worktreeAbsPath,
  commitSha
) {
  if (!mainRepoPath || !localBranch || !worktreeAbsPath || !commitSha) {
    throw new Error('createSubagentGitWorktree: missing required arguments');
  }
  if (await isLinkedWorktree(worktreeAbsPath)) {
    if (await subagentWorktreeHeadAtBranch(worktreeAbsPath, localBranch, commitSha)) {
      return { worktreePath: worktreeAbsPath };
    }
    await removeSubagentGitWorktree(mainRepoPath, worktreeAbsPath);
  }
  try {
    await fs.promises.rm(worktreeAbsPath, { recursive: true, force: true });
  } catch {
    /* path may not exist */
  }
  const branchAtCommit = await ensureLocalBranchAtCommit(mainRepoPath, localBranch, commitSha);
  const addArgs = ['worktree', 'add'];
  if (!branchAtCommit) addArgs.push('-b', localBranch);
  addArgs.push(worktreeAbsPath);
  if (branchAtCommit) addArgs.push(localBranch);
  else addArgs.push(commitSha);
  await execFileAsync('git', addArgs, {
    cwd: mainRepoPath,
    stdio: 'pipe',
  });
  return { worktreePath: worktreeAbsPath };
}

/** Best-effort `git worktree remove` for a subagent checkout. */
export async function removeSubagentGitWorktree(mainRepoPath, worktreeAbsPath) {
  if (!mainRepoPath || !worktreeAbsPath) return;
  try {
    await fs.promises.access(worktreeAbsPath);
  } catch {
    return;
  }
  try {
    await fs.promises.access(mainRepoPath);
    await execFileAsync('git', ['worktree', 'remove', '--force', worktreeAbsPath], {
      cwd: mainRepoPath,
      stdio: 'pipe',
    });
  } catch {
    /* directory may already be unlinked */
  }
}

/** Best-effort delete of a throwaway local branch from the main repo clone. */
export async function deleteLocalGitBranchBestEffort(mainRepoPath, branch) {
  if (!mainRepoPath || !branch) return;
  try {
    await execFileAsync('git', ['branch', '-D', branch], {
      cwd: mainRepoPath,
      stdio: 'pipe',
    });
  } catch {
    /* missing ref or still checked out elsewhere */
  }
}

/** Prefer the archived session's unique local ref when it still exists in the main repo clone. */
export async function resolveRestoreWorktreeBranches(mainRepoPath, session) {
  const remoteBranch = session.remote_branch;
  const localBranch = session.local_branch;
  if (localBranch && localBranch !== remoteBranch && mainRepoPath) {
    try {
      await execFileAsync('git', ['rev-parse', '--verify', `refs/heads/${localBranch}`], {
        cwd: mainRepoPath,
        stdio: 'pipe',
      });
      return { branch: localBranch, localBranch };
    } catch {
      /* fall through */
    }
  }
  const branch = remoteBranch || localBranch;
  if (!branch) {
    return { branch: null, localBranch: null };
  }
  const resolvedLocal = localBranch || uniqueLocalBranch(branch, session.short_id) || branch;
  return { branch, localBranch: resolvedLocal };
}
