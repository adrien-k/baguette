import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export function gitAuthArgs(token) {
  const encoded = Buffer.from(`x-access-token:${token}`).toString('base64');
  return ['-c', `http.https://github.com/.extraheader=Authorization: Basic ${encoded}`];
}

export function sanitizeGitError(token, err) {
  const encoded = Buffer.from(`x-access-token:${token}`).toString('base64');
  const sanitize = (s) =>
    typeof s === 'string' ? s.replaceAll(encoded, '[REDACTED]').replaceAll(token, '[REDACTED]') : s;
  err.message = sanitize(err.message);
  if (err.stderr) err.stderr = sanitize(err.stderr.toString());
  if (err.stdout) err.stdout = sanitize(err.stdout.toString());
  return err;
}

/**
 * Normalize a git auth argument: a token string (or null) is GitHub HTTPS / local,
 * an object `{ mode, token, userId }` selects github | local.
 */
export function normalizeGitAuth(tokenOrAuth) {
  if (tokenOrAuth && typeof tokenOrAuth === 'object') {
    const mode = tokenOrAuth.mode ?? (tokenOrAuth.token ? 'github' : 'local');
    return { ...tokenOrAuth, mode };
  }
  if (typeof tokenOrAuth === 'string' && tokenOrAuth) {
    return { mode: 'github', token: tokenOrAuth };
  }
  return { mode: 'local', token: tokenOrAuth ?? null };
}

/**
 * Build git argv + exec options for `gitWithAuth` without running git.
 * GitHub mode adds the HTTPS extraheader; local mode is plain git.
 */
export function buildGitAuthInvocation(auth, args, opts = {}) {
  if (auth?.mode === 'github' && auth.token) {
    return {
      args: [...gitAuthArgs(auth.token), ...args],
      opts,
    };
  }
  return { args: [...args], opts };
}

export async function gitWithAuth(auth, args, opts = {}) {
  const resolved = normalizeGitAuth(auth);
  const invocation = buildGitAuthInvocation(resolved, args, opts);
  try {
    return await execFileAsync('git', invocation.args, invocation.opts);
  } catch (err) {
    if (resolved.mode === 'github' && resolved.token) {
      throw sanitizeGitError(resolved.token, err);
    }
    throw err;
  }
}

/** Thin wrapper for GitHub-HTTPS / local call sites that still pass a token string. */
export async function gitWithToken(token, args, opts) {
  return gitWithAuth({ mode: token ? 'github' : 'local', token }, args, opts);
}

let _lfsAvailable = null;
export async function lfsAvailable() {
  if (_lfsAvailable === null) {
    try {
      await execFileAsync('git', ['lfs', 'version'], { stdio: 'pipe' });
      _lfsAvailable = true;
    } catch {
      _lfsAvailable = false;
    }
  }
  return _lfsAvailable;
}

/**
 * Checks whether the remote branch has commits that are not yet in the local branch.
 * Returns true if a pull-sync turn should be injected.
 */
export async function remoteHasNewCommits(worktreePath, remoteBranch, token, _repoFullName) {
  try {
    await gitWithAuth(token, ['fetch', 'origin', remoteBranch], {
      cwd: worktreePath,
      stdio: 'pipe',
    });
    const { stdout: behind } = await execFileAsync(
      'git',
      ['rev-list', '--count', `HEAD..origin/${remoteBranch}`],
      { cwd: worktreePath }
    );
    return parseInt(behind.trim(), 10) > 0;
  } catch {
    return false;
  }
}

function isGitBranchCheckedOutElsewhere(stderr) {
  const text = typeof stderr === 'string' ? stderr : (stderr?.toString?.() ?? '');
  return /already checked out/i.test(text) || /is already used by worktree/i.test(text);
}

async function findGitWorktreePathForBranch(mainRepoPath, branchName) {
  const { stdout } = await execFileAsync(
    'git',
    ['-C', mainRepoPath, 'worktree', 'list', '--porcelain'],
    { maxBuffer: 64 * 1024, stdio: 'pipe' }
  );
  let currentPath = null;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      currentPath = line.slice('worktree '.length).trim();
    } else if (line.startsWith('branch refs/heads/') && currentPath) {
      const ref = line.slice('branch '.length).trim();
      if (ref === `refs/heads/${branchName}`) {
        return currentPath;
      }
    }
  }
  return null;
}

async function assertGitWorktreeClean(worktreePath) {
  const { stdout } = await execFileAsync('git', ['-C', worktreePath, 'status', '--porcelain'], {
    maxBuffer: 64 * 1024,
    stdio: 'pipe',
  });
  if (stdout.trim()) {
    throw new Error(
      `Cannot merge: ${worktreePath} has uncommitted changes. Commit or stash them and try again.`
    );
  }
}

/**
 * Merge the session branch into `baseBranch` in the main repo clone. Uses `sourceBranch`
 * (typically the session `local_branch`) at the current worktree HEAD.
 */
export async function gitMergeSessionIntoBase({
  worktreePath,
  mainRepoPath,
  baseBranch,
  sourceBranch,
}) {
  if (!worktreePath || !mainRepoPath || !baseBranch || !sourceBranch) {
    throw new Error('gitMergeSessionIntoBase: missing required arguments');
  }

  const { stdout: headSha } = await execFileAsync(
    'git',
    ['-C', worktreePath, 'rev-parse', 'HEAD'],
    {
      maxBuffer: 256,
      stdio: 'pipe',
    }
  );
  const sha = headSha.trim();
  if (!sha) throw new Error('Could not resolve worktree HEAD');

  const mergeRef = sourceBranch === baseBranch ? sha : sourceBranch;
  if (sourceBranch !== baseBranch) {
    await execFileAsync(
      'git',
      ['-C', mainRepoPath, 'update-ref', `refs/heads/${sourceBranch}`, sha],
      { stdio: 'pipe' }
    );
  }

  const runMerge = async (cwd) => {
    await execFileAsync('git', ['-C', cwd, 'merge', '--no-edit', mergeRef], {
      stdio: 'pipe',
      maxBuffer: 1024 * 512,
    });
  };

  let mergeCwd = mainRepoPath;
  try {
    try {
      await execFileAsync('git', ['-C', mainRepoPath, 'checkout', baseBranch], {
        stdio: 'pipe',
      });
      await runMerge(mainRepoPath);
    } catch (checkoutErr) {
      const stderr = checkoutErr.stderr?.toString?.() ?? '';
      if (!isGitBranchCheckedOutElsewhere(stderr)) {
        throw checkoutErr;
      }
      const existingPath = await findGitWorktreePathForBranch(mainRepoPath, baseBranch);
      if (!existingPath) {
        throw new Error(
          `${baseBranch} is checked out in another worktree but its path could not be resolved`
        );
      }
      await assertGitWorktreeClean(existingPath);
      mergeCwd = existingPath;
      await runMerge(existingPath);
    }
  } catch (mergeErr) {
    const stderr = mergeErr.stderr?.toString?.() ?? mergeErr.message ?? '';
    await execFileAsync('git', ['-C', mergeCwd, 'merge', '--abort'], { stdio: 'pipe' }).catch(
      () => {}
    );
    if (/CONFLICT/i.test(stderr)) {
      const err = new Error(
        `Merge conflicts while merging into ${baseBranch}. Resolve conflicts in the repository and try again.\n\n${stderr.trim()}`
      );
      err.conflict = true;
      throw err;
    }
    throw mergeErr;
  }

  return { ok: true, baseBranch, sourceBranch, headSha: sha };
}

// ─── Session-level git & PR helpers (used by session-socket) ──────────────────

export async function gitPull(worktreePath, remoteBranch, token) {
  try {
    await gitWithAuth(token, ['ls-remote', '--exit-code', 'origin', remoteBranch], {
      cwd: worktreePath,
      stdio: 'pipe',
    });
  } catch {
    return { ok: true, message: 'Remote branch not found, skipping pull' };
  }

  await gitWithAuth(token, ['pull', '--no-rebase', 'origin', remoteBranch], {
    cwd: worktreePath,
    stdio: 'pipe',
  });
  if (await lfsAvailable()) {
    try {
      await gitWithAuth(token, ['lfs', 'pull'], { cwd: worktreePath, stdio: 'pipe' });
    } catch {
      /* repo may not use LFS */
    }
  }
  return { ok: true };
}

export async function gitFetch(worktreePath, token, branch) {
  const args = branch
    ? ['fetch', 'origin', `+${branch}:refs/remotes/origin/${branch}`]
    : ['fetch', '--all'];
  const { stdout: output } = await gitWithAuth(token, args, {
    cwd: worktreePath,
    stdio: 'pipe',
  });
  return { ok: true, output: output || '' };
}

/**
 * Push the current HEAD to origin and return the branch name.
 * Throws with a `rejected` property if the push is rejected.
 */
export async function gitPush(
  worktreePath,
  token,
  { branch, sourceBranch, force = false, forceOverwrite = false } = {}
) {
  const currentBranch = (
    await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: worktreePath })
  ).stdout.trim();
  const targetBranch = branch ?? currentBranch;
  let refspec;
  if (sourceBranch) {
    refspec = `${sourceBranch}:${targetBranch}`;
  } else if (!currentBranch || currentBranch === 'HEAD' || currentBranch === targetBranch) {
    refspec = targetBranch;
  } else {
    refspec = `HEAD:${targetBranch}`;
  }

  const pushArgs = ['push', '--set-upstream'];
  if (forceOverwrite) pushArgs.push('--force');
  else if (force) pushArgs.push('--force-with-lease');
  pushArgs.push('origin', refspec);

  try {
    await gitWithAuth(token, pushArgs, {
      cwd: worktreePath,
      stdio: 'pipe',
    });
  } catch (pushErr) {
    const stderr = pushErr.stderr?.toString() ?? '';
    if (stderr.includes('[rejected]') || stderr.includes('Updates were rejected')) {
      const guidance =
        force || forceOverwrite
          ? 'Force push rejected: the remote ref has been updated since your last fetch. ' +
            'Call GitFetch to update your tracking refs, then try GitPush with force again.'
          : 'Push rejected: the remote has changes not present locally. ' +
            'Call GitPull to pull the latest changes, resolve any conflicts, then call GitPush again.';
      const err = new Error(`${guidance}\n\nOriginal error:\n${stderr.trim()}`);
      err.rejected = true;
      throw err;
    }
    throw pushErr;
  }

  return { ok: true, branch: targetBranch };
}

/**
 * Returns the number of commits on HEAD that are not on any remote-tracking ref.
 * Commits already reachable from another remote branch (for example a stacked
 * parent) are not counted, even if `origin/<session remote_branch>` was never pushed.
 * @returns {Promise<number>}
 */
export async function gitCommitsNotOnAnyRemote(worktreePath, localRef = 'HEAD') {
  const rev = localRef || 'HEAD';
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', worktreePath, 'rev-list', '--count', rev, '--not', '--remotes'],
      { maxBuffer: 256 }
    );
    return parseInt(stdout.trim(), 10) || 0;
  } catch {
    return 0;
  }
}

/**
 * Returns the number of local commits not yet on the session remote branch.
 * When `remoteBranch` is set, counts `origin/<remoteBranch>..<localRef>` so a unique
 * local worktree branch is not treated as fully unpushed. `localRef` defaults to HEAD.
 * Falls back to `refs/heads/<remoteBranch>..<localRef>`, then commits since merge-base
 * with `baseBranch` when set, then `<localRef> --not --remotes` if the origin ref is
 * missing. When `missingOriginRefMeansUnpushed` is true, a missing `origin/<remoteBranch>`
 * returns 1 instead of that fallback (for alternate-target pushes where the local ref may
 * already be on the session remote).
 * @returns {Promise<number>}
 */
export async function gitCommitsToPush(worktreePath, remoteBranch = null, options = {}) {
  const { missingOriginRefMeansUnpushed = false, localRef = 'HEAD', baseBranch = null } = options;
  const local = localRef || 'HEAD';
  try {
    if (remoteBranch) {
      try {
        await execFileAsync(
          'git',
          ['-C', worktreePath, 'rev-parse', '--verify', `origin/${remoteBranch}`],
          { maxBuffer: 256 }
        );
      } catch {
        if (missingOriginRefMeansUnpushed) {
          return 1;
        }
        try {
          await execFileAsync(
            'git',
            ['-C', worktreePath, 'rev-parse', '--verify', `refs/heads/${remoteBranch}`],
            { maxBuffer: 256 }
          );
          const { stdout } = await execFileAsync(
            'git',
            ['-C', worktreePath, 'rev-list', '--count', `refs/heads/${remoteBranch}..${local}`],
            { maxBuffer: 256 }
          );
          const aheadOfLocal = parseInt(stdout.trim(), 10) || 0;
          if (aheadOfLocal > 0) return aheadOfLocal;
        } catch {
          /* no local branch ref */
        }
        if (baseBranch) {
          return gitRevListCountSinceBase(worktreePath, baseBranch, local);
        }
        return gitCommitsNotOnAnyRemote(worktreePath, local);
      }
      const { stdout } = await execFileAsync(
        'git',
        ['-C', worktreePath, 'rev-list', '--count', `origin/${remoteBranch}..${local}`],
        { maxBuffer: 256 }
      );
      return parseInt(stdout.trim(), 10) || 0;
    }
    return gitCommitsNotOnAnyRemote(worktreePath, local);
  } catch {
    return 0;
  }
}

async function mergeBaseWithBaseBranch(worktreePath, baseBranch) {
  if (!baseBranch) return null;
  let ref = `origin/${baseBranch}`;
  try {
    await execFileAsync('git', ['-C', worktreePath, 'rev-parse', '--verify', ref], {
      maxBuffer: 256,
      stdio: 'pipe',
    });
  } catch {
    ref = baseBranch;
  }
  const { stdout } = await execFileAsync('git', ['-C', worktreePath, 'merge-base', 'HEAD', ref], {
    maxBuffer: 256,
  });
  return stdout.trim() || null;
}

/**
 * Commits on `localRef` since merge-base with base branch.
 * @returns {Promise<number>}
 */
export async function gitRevListCountSinceBase(worktreePath, baseBranch, localRef = 'HEAD') {
  try {
    const base = await mergeBaseWithBaseBranch(worktreePath, baseBranch);
    if (!base) return 0;
    const local = localRef || 'HEAD';
    const { stdout } = await execFileAsync(
      'git',
      ['-C', worktreePath, 'rev-list', '--count', `${base}..${local}`],
      { maxBuffer: 256 }
    );
    return parseInt(stdout.trim(), 10) || 0;
  } catch {
    return 0;
  }
}

/**
 * Commits on the session branch since merge-base with base branch.
 * @returns {Promise<number>}
 */
export async function gitCommitCountSinceBase(worktreePath, baseBranch) {
  return gitRevListCountSinceBase(worktreePath, baseBranch, 'HEAD');
}

const GIT_LOG_FIELD_SEP = '\x1e';
const GIT_LOG_RECORD_SEP = '\x1d';

/**
 * Parses `git log --format=…` output produced by gitLogSinceBase.
 * @returns {Array<{ sha: string, short_sha: string, subject: string, author_name: string, author_email: string, author_date: string }>}
 */
export function parseGitLogSinceBaseOutput(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  return trimmed
    .split(GIT_LOG_RECORD_SEP)
    .filter((record) => record.length > 0)
    .map((record) => {
      const [sha, short_sha, subject, author_name, author_email, author_date] =
        record.split(GIT_LOG_FIELD_SEP);
      return { sha, short_sha, subject, author_name, author_email, author_date };
    })
    .filter((commit) => Boolean(commit.sha));
}

/**
 * Commits on HEAD since merge-base with base branch (same range as session diff).
 * @returns {Promise<Array<{ sha: string, short_sha: string, subject: string, author_name: string, author_email: string, author_date: string }>>}
 */
export async function gitLogSinceBase(worktreePath, baseBranch, { limit = 100 } = {}) {
  try {
    const base = await mergeBaseWithBaseBranch(worktreePath, baseBranch);
    if (!base) return [];
    const { stdout } = await execFileAsync(
      'git',
      [
        '-C',
        worktreePath,
        'log',
        `${base}..HEAD`,
        `-n`,
        String(limit),
        `--format=%H${GIT_LOG_FIELD_SEP}%h${GIT_LOG_FIELD_SEP}%s${GIT_LOG_FIELD_SEP}%an${GIT_LOG_FIELD_SEP}%ae${GIT_LOG_FIELD_SEP}%aI${GIT_LOG_RECORD_SEP}`,
      ],
      { maxBuffer: 1024 * 512 }
    );
    return parseGitLogSinceBaseOutput(stdout);
  } catch {
    return [];
  }
}

/**
 * Returns the short SHA of HEAD and of a remote ref.
 * If remoteBranch is provided, resolves `origin/<remoteBranch>`; otherwise uses `@{u}`.
 * @returns {Promise<{ localSha: string|null, remoteSha: string|null }>}
 */
export async function gitLocalAndRemoteSha(worktreePath, remoteBranch = null, localRef = null) {
  const remoteRef = remoteBranch ? `origin/${remoteBranch}` : '@{u}';
  const localRev = localRef || 'HEAD';
  const [localResult, remoteResult] = await Promise.allSettled([
    execFileAsync('git', ['-C', worktreePath, 'rev-parse', '--short', localRev], {
      maxBuffer: 256,
    }),
    execFileAsync('git', ['-C', worktreePath, 'rev-parse', '--short', remoteRef], {
      maxBuffer: 256,
    }),
  ]);
  return {
    localSha: localResult.status === 'fulfilled' ? localResult.value.stdout.trim() || null : null,
    remoteSha:
      remoteResult.status === 'fulfilled' ? remoteResult.value.stdout.trim() || null : null,
  };
}

export {
  parseGitNumstat,
  gitDiff,
  gitShowCommitDiff,
  gitDiffNumstat,
  gitShowCommitNumstat,
} from './git-diff.js';
