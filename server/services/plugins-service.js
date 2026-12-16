import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { execFile } from 'child_process';
import { promisify } from 'util';
import crypto from 'crypto';
import logger from '../logger.js';
import { DATA_DIR, resolveDataDirRelativePath } from '../config.js';
import { gitAuthArgs, sanitizeGitError } from './github.js';

const execFileAsync = promisify(execFile);

/**
 * Parse a GitHub plugin URL.
 * Accepts:
 *   https://github.com/owner/repo
 *   https://github.com/owner/repo/tree/branch[/path/to/plugin]
 * Plain repo URLs (no /tree/branch) default to the "main" branch.
 * If the path is omitted, the plugin lives at the repo root (path ".").
 * Returns: { owner, repo, branch, pluginPath }
 */
export function parsePluginInput(input) {
  input = input.trim();

  // Try full URL with /tree/branch first
  const treeMatch = input.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)(?:\/(.*))?$/
  );
  if (treeMatch) {
    let pluginPath = (treeMatch[4] ?? '').replace(/\/$/, '');
    if (!pluginPath) pluginPath = '.';
    return {
      owner: treeMatch[1],
      repo: treeMatch[2],
      branch: treeMatch[3],
      pluginPath,
    };
  }

  // Try plain repo URL: https://github.com/owner/repo
  const repoMatch = input.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)\/?$/);
  if (repoMatch) {
    return {
      owner: repoMatch[1],
      repo: repoMatch[2],
      branch: 'main',
      pluginPath: '.',
    };
  }

  throw new Error(
    `Invalid plugin URL: "${input}". Expected https://github.com/owner/repo or …/tree/branch/path/to/plugin`
  );
}

/**
 * Get the remote HEAD sha for a branch without cloning.
 * Used to check whether a refresh is needed.
 */
export async function getRemoteSha(owner, repo, branch, token) {
  try {
    const { stdout } = await withTokenFallback(token, (authArgs) =>
      execFileAsync(
        'git',
        [...authArgs, 'ls-remote', repoUrl(owner, repo), `refs/heads/${branch}`],
        { timeout: 15000 }
      )
    );
    const sha = stdout.trim().split(/\s+/)[0];
    return sha || null;
  } catch {
    return null;
  }
}

function repoUrl(owner, repo) {
  return `https://github.com/${owner}/${repo}.git`;
}

/**
 * Runs a git operation against a plugin's repo, retrying without credentials if the authenticated
 * attempt fails. Plugin marketplaces are arbitrary third-party repos, so a GitHub App token —
 * scoped to only the repos the user granted Baguette — will not cover them. Most marketplaces are
 * public and clone fine with no credentials at all.
 *
 * Credentials are passed as `-c http.…extraheader` args rather than in the remote URL: git does
 * not persist command-line `-c` overrides into the clone's `.git/config`, so a root-level plugin
 * (whose `.git` directory gets copied into DATA_DIR alongside its files) cannot leak the token.
 *
 * @param {string | undefined} token
 * @param {(authArgs: string[]) => Promise<T>} run  Receives git args to prepend, possibly empty
 * @returns {Promise<T>}
 */
async function withTokenFallback(token, run) {
  if (!token) return run([]);
  try {
    return await run(gitAuthArgs(token));
  } catch (err) {
    try {
      return await run([]);
    } catch {
      // The authenticated failure is usually the more informative one, but git can echo the
      // extraheader back in its output, so scrub the token before rethrowing.
      throw sanitizeGitError(token, err);
    }
  }
}

/**
 * Clone the plugin directory via git sparse-checkout into a temp dir,
 * validate that .claude-plugin/plugin.json exists, then move to DATA_DIR.
 *
 * Returns: { localPath: string (relative to DATA_DIR), sha: string, pluginJson: object }
 * Throws if .claude-plugin/plugin.json is missing.
 */
export async function downloadPlugin(owner, repo, branch, pluginPath, token) {
  const pluginsRoot = path.resolve(DATA_DIR, 'plugins');
  const localRelPath = path.join('plugins', owner, repo, pluginPath);
  const localAbsPath = path.resolve(DATA_DIR, localRelPath);
  if (!localAbsPath.startsWith(pluginsRoot + path.sep)) {
    throw new Error(`Invalid plugin path: "${localRelPath}" escapes plugins directory`);
  }

  const tmpId = crypto.randomBytes(8).toString('hex');
  const tmpDir = path.join(os.tmpdir(), `baguette-plugin-${tmpId}`);
  const resolvedTmpDir = path.resolve(tmpDir);
  const pluginDir = path.resolve(tmpDir, pluginPath);
  if (pluginDir !== resolvedTmpDir && !pluginDir.startsWith(resolvedTmpDir + path.sep)) {
    throw new Error(`Invalid plugin path: "${pluginPath}" escapes clone directory`);
  }

  try {
    // Sparse clone — only metadata, no blobs yet. Each attempt starts from a clean temp dir so a
    // partial clone from a failed authenticated attempt cannot poison the retry.
    await withTokenFallback(token, async (authArgs) => {
      await fs.rm(tmpDir, { recursive: true, force: true });
      return execFileAsync(
        'git',
        [
          ...authArgs,
          'clone',
          '--filter=blob:none',
          '--sparse',
          '--depth=1',
          `--branch=${branch}`,
          repoUrl(owner, repo),
          tmpDir,
        ],
        { timeout: 60000 }
      );
    });

    // Check out only the plugin subdirectory
    if (pluginPath === '.') {
      // When the plugin lives at the repo root, disable sparse checkout
      // so all files (including .claude-plugin/) are materialized.
      // `sparse-checkout set --cone .` treats "." as a literal dir name
      // rather than the repo root, which leaves subdirectories missing.
      await execFileAsync('git', ['-C', tmpDir, 'sparse-checkout', 'disable'], { timeout: 30000 });
    } else {
      await execFileAsync('git', ['-C', tmpDir, 'sparse-checkout', 'set', '--cone', pluginPath], {
        timeout: 30000,
      });
    }

    // Validate .claude-plugin/plugin.json
    const pluginJsonPath = path.join(pluginDir, '.claude-plugin', 'plugin.json');
    let pluginJson;
    try {
      const raw = await fs.readFile(pluginJsonPath, 'utf8');
      pluginJson = JSON.parse(raw);
    } catch {
      throw new Error(
        `Plugin is missing .claude-plugin/plugin.json. Make sure the URL points to a valid Claude Code plugin directory.`
      );
    }

    // Get sha
    const { stdout: shaOut } = await execFileAsync('git', ['-C', tmpDir, 'rev-parse', 'HEAD'], {
      timeout: 10000,
    });
    const sha = shaOut.trim();

    // Move plugin directory to its final location in DATA_DIR
    await fs.mkdir(path.dirname(localAbsPath), { recursive: true });
    // Remove existing destination if present, then copy
    await fs.rm(localAbsPath, { recursive: true, force: true });
    await copyDir(pluginDir, localAbsPath, pluginsRoot);

    return { localPath: localRelPath, sha, pluginJson };
  } finally {
    // Always clean up temp dir
    await fs
      .rm(tmpDir, { recursive: true, force: true })
      .catch((err) =>
        logger.warn({ err, tmpDir }, 'Failed to clean up plugin temp dir (non-fatal)')
      );
  }
}

export async function copyDir(src, dest, allowedRoot = path.resolve(dest)) {
  const resolvedDest = path.resolve(dest);
  const resolvedRoot = path.resolve(allowedRoot);
  if (resolvedDest !== resolvedRoot && !resolvedDest.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Invalid plugin destination path: "${resolvedDest}" escapes "${resolvedRoot}"`);
  }

  const srcStat = await fs.lstat(src);
  if (srcStat.isSymbolicLink()) {
    throw new Error(`Plugin contains unsupported symbolic link: ${src}`);
  }

  await fs.mkdir(resolvedDest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(resolvedDest, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Plugin contains unsupported symbolic link: ${srcPath}`);
    }
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath, resolvedRoot);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    } else {
      throw new Error(`Plugin contains unsupported file type: ${srcPath}`);
    }
  }
}

/**
 * Remove a plugin's local files.
 */
export async function removePluginFiles(localPath) {
  const absPath = resolveDataDirRelativePath(localPath);
  await fs.rm(absPath, { recursive: true, force: true }).catch((err) => {
    logger.warn({ err, absPath }, 'Failed to remove plugin files (non-fatal)');
  });
}
