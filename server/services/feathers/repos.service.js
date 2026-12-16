import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { KnexService } from '@feathersjs/knex';

const execFileAsync = promisify(execFile);
import { Conflict, NotFound } from 'feathers/errors';
import {
  listUserInstallations,
  listInstallationRepos,
  listUserReposForPicker,
  orgLoginsFromRepos,
  cacheScopeForUser,
  clearReposCache,
  clearUserReposPickerCache,
  clearInstallationsCache,
  clearBranchesCache,
  listBranches,
  ensureMainClone,
  initLocalRepo,
  ensureLocalClone,
  toStrippedName,
  findPublicRemoteRepos,
} from '../github.js';
import { loadBaguetteConfig } from '../baguette-config.js';
import { requireUser, requireAdmin, only } from './hooks.js';
import { parseAgentFixedPushBranches } from '../../../shared/agent-fixed-push-branches.js';
import { getGithubToken } from '../agent-settings.js';
import { REPOS_DIR, normalizeRepoPathForStorage, resolveRepoPath } from '../../config.js';

import { gitHubOriginFromFullName, isLocalRepo } from '../../../shared/repo-origin.js';

const WRITABLE_REPO_FIELDS = ['agent_fixed_push_branches'];

function formatRepoRow(repo) {
  if (!repo) return repo;
  return {
    ...repo,
    agent_fixed_push_branches: parseAgentFixedPushBranches(repo),
  };
}

function formatReposResult(context) {
  if (Array.isArray(context.result)) {
    context.result = context.result.map(formatRepoRow);
  } else if (context.result?.data) {
    context.result.data = context.result.data.map(formatRepoRow);
  } else if (context.result) {
    context.result = formatRepoRow(context.result);
  }
  return context;
}

function serializeAgentFixedPushBranchesOnWrite(context) {
  if (
    context.method !== 'patch' ||
    !Object.prototype.hasOwnProperty.call(context.data, 'agent_fixed_push_branches')
  ) {
    return context;
  }
  const branches = parseAgentFixedPushBranches({
    agent_fixed_push_branches: context.data.agent_fixed_push_branches,
  });
  context.data.agent_fixed_push_branches = branches.length ? JSON.stringify(branches) : null;
  return context;
}

/** Patches are limited to repo settings; caller must be linked via user_repos. */
async function requireLinkedUserRepo(context) {
  if (context.method !== 'patch' || context.id == null) return context;
  const db = context.app.get('db');
  const userId = context.params.user?.id;
  const link = await db('user_repos').where({ user_id: userId, repo_id: context.id }).first();
  if (!link) throw new NotFound('Repository not found');
  delete context.params.knex;
  return context;
}

function assertCompatibleExistingRepo(repo, { origin, accessMode }) {
  if (!repo) return;
  const existingMode = repo.access_mode || 'github';
  const existingOrigin =
    repo.origin || (existingMode === 'github' ? gitHubOriginFromFullName(repo.full_name) : null);
  if (existingMode === accessMode && existingOrigin === origin) return;
  throw new Conflict('Repository name already registered');
}

async function allocateStrippedName(db, base, existingStripped) {
  if (existingStripped) return existingStripped;
  const taken = await db('repos').where({ stripped_name: base }).first();
  if (!taken) return base;
  let n = 0;
  while (
    await db('repos')
      .where({ stripped_name: `${base}-${n}` })
      .first()
  )
    n++;
  return `${base}-${n}`;
}

async function linkedUsersByRepoIds(db, repoIds) {
  const usersByRepo = Object.fromEntries(repoIds.map((id) => [id, []]));
  if (repoIds.length === 0) return usersByRepo;
  const rows = await db('user_repos')
    .join('users', 'users.id', 'user_repos.user_id')
    .whereIn('user_repos.repo_id', repoIds)
    .select('user_repos.repo_id', 'users.id as user_id', 'users.username', 'users.avatar_url')
    .orderBy('users.username');
  for (const row of rows) {
    const list = usersByRepo[row.repo_id];
    if (!list) continue;
    list.push({
      id: row.user_id,
      username: row.username,
      avatar_url: row.avatar_url ?? null,
    });
  }
  return usersByRepo;
}

class ReposService extends KnexService {
  setup(app) {
    this.app = app;
  }

  /** Load decrypted user secrets (PAT override) for GitHub API calls. */
  async _loadUserForGithub(params) {
    const fromParams = params.user;
    const id = fromParams?.id;
    if (!id) return fromParams;
    try {
      const fromDb = await this.app.service('users').get(id, {});
      return {
        ...fromDb,
        github_token: fromDb.github_token || fromParams.github_token || null,
        access_token: fromDb.access_token || fromParams.access_token || null,
      };
    } catch {
      return fromParams;
    }
  }

  /**
   * Returns repos linked to the current user via user_repos, with session_count and exists_on_fs.
   * Plain array (no pagination) — repos list is small.
   */
  async find(params) {
    const db = this.options.Model;
    const repos = await db('repos')
      .join('user_repos', 'repos.id', 'user_repos.repo_id')
      .where('user_repos.user_id', params.user.id)
      .select(
        'repos.id',
        'repos.full_name',
        'repos.stripped_name',
        'repos.repo_path',
        'repos.default_branch',
        'repos.origin',
        'repos.access_mode',
        'repos.created_at',
        'user_repos.id as user_repo_id',
        'user_repos.show_in_all_sessions',
        'repos.agent_fixed_push_branches'
      )
      .whereNull('repos.deleted_at')
      .orderBy('repos.full_name');

    if (repos.length === 0) return [];

    const counts = await db('sessions')
      .whereIn(
        'repo_id',
        repos.map((r) => r.id)
      )
      .whereNull('archived_at')
      .groupBy('repo_id')
      .select('repo_id')
      .count('* as cnt');
    const countMap = Object.fromEntries(counts.map((c) => [c.repo_id, Number(c.cnt)]));

    const existsOnFs = await Promise.all(
      repos.map((r) =>
        resolveRepoPath(r)
          ? fs.promises
              .access(resolveRepoPath(r))
              .then(() => true)
              .catch(() => false)
          : Promise.resolve(false)
      )
    );
    return repos.map((r, i) =>
      formatRepoRow({
        ...r,
        session_count: countMap[r.id] ?? 0,
        exists_on_fs: existsOnFs[i],
        show_in_all_sessions: r.show_in_all_sessions !== 0 && r.show_in_all_sessions !== false,
      })
    );
  }

  async get(id, params) {
    const row = await super.get(id, params);
    return formatRepoRow(row);
  }

  /**
   * Returns all registered repos (admin view) with session_count and exists_on_fs.
   */
  async findAll(_data, _params) {
    const db = this.options.Model;
    const repos = await db('repos')
      .select(
        'repos.id',
        'repos.full_name',
        'repos.stripped_name',
        'repos.repo_path',
        'repos.default_branch',
        'repos.origin',
        'repos.access_mode',
        'repos.created_at'
      )
      .whereNull('repos.deleted_at')
      .orderBy('repos.full_name');

    if (repos.length === 0) return [];

    const counts = await db('sessions')
      .whereIn(
        'repo_id',
        repos.map((r) => r.id)
      )
      .whereNull('archived_at')
      .groupBy('repo_id')
      .select('repo_id')
      .count('* as cnt');
    const countMap = Object.fromEntries(counts.map((c) => [c.repo_id, Number(c.cnt)]));

    const existsOnFs = await Promise.all(
      repos.map((r) =>
        resolveRepoPath(r)
          ? fs.promises
              .access(resolveRepoPath(r))
              .then(() => true)
              .catch(() => false)
          : Promise.resolve(false)
      )
    );
    const usersByRepo = await linkedUsersByRepoIds(
      db,
      repos.map((r) => r.id)
    );

    return repos.map((r, i) => ({
      ...r,
      session_count: countMap[r.id] ?? 0,
      exists_on_fs: existsOnFs[i],
      users: usersByRepo[r.id] ?? [],
    }));
  }

  /**
   * Clone (or re-fetch) the main repo from GitHub and register it in the DB.
   * Also checks for baguette/host config in the repo.
   */
  async create(data, params) {
    const fullName = data.full_name ?? data.fullName;
    const db = this.options.Model;
    const origin = gitHubOriginFromFullName(fullName);
    if (!origin) throw new Error(`Not a GitHub repository full name: ${fullName}`);

    let repo = await db('repos').where({ full_name: fullName }).first();
    assertCompatibleExistingRepo(repo, { origin, accessMode: 'github' });

    const strippedName = await allocateStrippedName(
      db,
      toStrippedName(fullName),
      repo?.stripped_name
    );

    const ghUser = await this._loadUserForGithub(params);
    const mainRepoPath = await ensureMainClone(
      { full_name: fullName, stripped_name: strippedName, repo_path: repo?.repo_path },
      getGithubToken(ghUser)
    );

    let defaultBranch;
    try {
      const { stdout } = await execFileAsync('git', ['symbolic-ref', '--short', 'HEAD'], {
        cwd: mainRepoPath,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      defaultBranch = stdout.trim() || 'main';
    } catch {
      defaultBranch = 'main';
    }

    const repoPathStored = normalizeRepoPathForStorage(mainRepoPath, strippedName);
    const now = new Date().toISOString();
    if (repo) {
      const updates = {
        repo_path: repoPathStored,
        stripped_name: strippedName,
        default_branch: defaultBranch,
        last_fetched_at: now,
        origin,
        access_mode: 'github',
      };
      if (repo.deleted_at) updates.deleted_at = null;
      await db('repos').where({ id: repo.id }).update(updates);
      repo = { ...repo, ...updates };
    } else {
      [repo] = await db('repos')
        .insert({
          full_name: fullName,
          stripped_name: strippedName,
          repo_path: repoPathStored,
          default_branch: defaultBranch,
          last_fetched_at: now,
          origin,
          access_mode: 'github',
        })
        .returning('*');
    }

    const mainRepoPathResolved = resolveRepoPath(repo);
    let hasBaguetteConfig = false;

    const tmpId = `_check_${Date.now()}`;
    const tmpWorktree = path.join(REPOS_DIR, repo.stripped_name, 'sessions', tmpId);
    try {
      await fs.promises.mkdir(path.dirname(tmpWorktree), { recursive: true });
      await execFileAsync('git', ['worktree', 'add', '--detach', tmpWorktree, defaultBranch], {
        cwd: mainRepoPathResolved,
        stdio: 'pipe',
      });

      const config = await loadBaguetteConfig(tmpWorktree);
      if (config) {
        hasBaguetteConfig = true;
      }

      await execFileAsync('git', ['worktree', 'remove', '--force', tmpWorktree], {
        cwd: mainRepoPathResolved,
        stdio: 'pipe',
      });
    } catch {
      await fs.promises.rm(tmpWorktree, { recursive: true, force: true }).catch(() => {});
    }

    // Link repo to the current user (ignore if already linked)
    await db('user_repos')
      .insert({ user_id: params.user.id, repo_id: repo.id })
      .onConflict(['user_id', 'repo_id'])
      .ignore();

    return { repo, hasBaguetteConfig };
  }

  /**
   * Admin full cleanup: kill sessions, remove FS, delete all user_repos entries, soft-delete repo.
   */
  async remove(id, _params) {
    const db = this.app.get('db');
    const repo = await db('repos').where({ id }).first();
    if (!repo) throw new NotFound('Repository not found');
    await this.app.service('sessions').removeByRepoId(id);

    if (repo.stripped_name) {
      const repoDir = path.join(REPOS_DIR, repo.stripped_name);
      await fs.promises.rm(repoDir, { recursive: true, force: true }).catch(() => {});
    }

    await db('user_repos').where({ repo_id: id }).delete();
    await db('repos').where({ id }).update({ deleted_at: new Date().toISOString() });
    return { ok: true };
  }

  /**
   * Unlink the current user's allocation. If no other users reference this repo, performs full cleanup.
   */
  async unlink(id, params) {
    const db = this.app.get('db');
    const repo = await db('repos').where({ id }).whereNull('deleted_at').first();
    if (!repo) throw new NotFound('Repository not found');

    await db('user_repos').where({ user_id: params.user.id, repo_id: id }).delete();

    await db('users')
      .where({ id: params.user.id, default_repo_id: id })
      .update({ default_repo_id: null });

    await this.app.service('sessions').removeByRepoId(id, { user: params.user });

    const remaining = await db('user_repos').where({ repo_id: id }).count('* as cnt').first();
    if (Number(remaining.cnt) === 0) {
      if (repo.stripped_name) {
        const repoDir = path.join(REPOS_DIR, repo.stripped_name);
        await fs.promises.rm(repoDir, { recursive: true, force: true }).catch(() => {});
      }
      await db('repos').where({ id }).update({ deleted_at: new Date().toISOString() });
    }

    return { ok: true };
  }

  /**
   * Accounts to group the repo picker by: the GitHub App installations, one per account
   * (personal or org) the App is installed on.
   */
  async findOrgs(data, params) {
    const user = await this._loadUserForGithub(params);
    const token = getGithubToken(user);
    const scope = cacheScopeForUser(user);
    if (user?.github_token) {
      const repos = await listUserReposForPicker(token, scope);
      return orgLoginsFromRepos(repos).map((login) => ({
        login,
        name: login,
        avatar_url: null,
      }));
    }
    const installations = await listUserInstallations(token, scope);
    return installations.map((i) => ({
      login: i.login,
      name: i.login,
      avatar_url: i.avatar_url,
    }));
  }

  /** List and filter the repos granted to an App installation. Returns { repos, has_more }. */
  async findRemote(data, params) {
    const { org = '', query = '' } = typeof data === 'string' ? { query: data } : data || {};
    const user = await this._loadUserForGithub(params);
    const token = getGithubToken(user);
    const scope = cacheScopeForUser(user);
    const q = query.trim().toLowerCase();

    if (user?.github_token) {
      const allRepos = await listUserReposForPicker(token, scope);
      const orgPrefix = org ? `${org.toLowerCase()}/` : '';
      const scoped = orgPrefix
        ? allRepos.filter((r) => r.full_name.toLowerCase().startsWith(orgPrefix))
        : allRepos;
      const filtered = q ? scoped.filter((r) => r.full_name.toLowerCase().includes(q)) : scoped;
      return { repos: filtered.slice(0, 20), has_more: filtered.length > 20 };
    }

    // `org` is the installation account login; resolve it to an installation id. The
    // installations list is cached, so this costs no extra request.
    const installations = await listUserInstallations(token, scope);
    const installation = installations.find((i) => i.login === org);
    const allRepos = installation ? await listInstallationRepos(token, scope, installation.id) : [];
    const filtered = q ? allRepos.filter((r) => r.full_name.toLowerCase().includes(q)) : allRepos;
    return { repos: filtered.slice(0, 20), has_more: filtered.length > 20 };
  }

  /** Search public GitHub repositories (not limited to App-granted repos). */
  async findPublicRemote(data, params) {
    const { query = '', org = '' } = typeof data === 'string' ? { query: data } : data || {};
    const user = await this._loadUserForGithub(params);
    const token = getGithubToken(user);
    const repos = await findPublicRemoteRepos(token, { query, org });
    return { repos, has_more: repos.length >= 20 };
  }

  async refresh(data, params) {
    const user = await this._loadUserForGithub(params);
    const scope = cacheScopeForUser(user);
    clearReposCache(scope);
    clearUserReposPickerCache(scope);
    clearInstallationsCache(scope);
    clearBranchesCache(scope);
    return { ok: true };
  }

  /** Fetch branches for a repo. Uses GitHub API for GitHub repos; reads local git refs for local repos. */
  async branches(data, params) {
    const fullName = data;
    const db = this.options.Model;
    const repo = await db('repos').where({ full_name: fullName }).whereNull('deleted_at').first();
    if (isLocalRepo(repo ?? fullName)) {
      const mainRepoPath = resolveRepoPath(repo);
      if (mainRepoPath) {
        const { stdout } = await execFileAsync(
          'git',
          ['branch', '--list', '--format=%(refname:short)'],
          {
            cwd: mainRepoPath,
            stdio: 'pipe',
          }
        );
        return { branches: stdout.split('\n').filter(Boolean) };
      }
      return { branches: [] };
    }
    const user = await this._loadUserForGithub(params);
    const branches = await listBranches(getGithubToken(user), cacheScopeForUser(user), fullName);
    return { branches };
  }

  /**
   * Create a brand-new local repo (by name) or import an existing local git directory (by path).
   * Settings UI only uses { name }; imports via { localPath } for existing git dirs.
   */
  async createLocal(data, params) {
    const { name, localPath } = data;
    if (!name && !localPath)
      throw new Error('Provide either name (new repo) or localPath (import)');

    const fullName = localPath ?? name;
    if (!localPath && name.includes('/')) throw new Error('Repo name must not contain "/"');

    const db = this.options.Model;
    let repo = await db('repos').where({ full_name: fullName }).first();
    assertCompatibleExistingRepo(repo, { origin: null, accessMode: 'local' });

    const strippedName = await allocateStrippedName(
      db,
      toStrippedName(localPath ? path.basename(localPath) : name),
      repo?.stripped_name
    );

    const repoPath = localPath
      ? await ensureLocalClone(localPath, strippedName)
      : await initLocalRepo(strippedName);

    let defaultBranch;
    try {
      const { stdout } = await execFileAsync('git', ['symbolic-ref', '--short', 'HEAD'], {
        cwd: repoPath,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      defaultBranch = stdout.trim() || 'main';
    } catch {
      defaultBranch = 'main';
    }

    const repoPathStored = normalizeRepoPathForStorage(repoPath, strippedName);
    const now = new Date().toISOString();
    if (repo) {
      const updates = {
        repo_path: repoPathStored,
        stripped_name: strippedName,
        default_branch: defaultBranch,
        last_fetched_at: now,
        origin: null,
        access_mode: 'local',
      };
      if (repo.deleted_at) updates.deleted_at = null;
      await db('repos').where({ id: repo.id }).update(updates);
      repo = { ...repo, ...updates };
    } else {
      [repo] = await db('repos')
        .insert({
          full_name: fullName,
          stripped_name: strippedName,
          repo_path: repoPathStored,
          default_branch: defaultBranch,
          last_fetched_at: now,
          origin: null,
          access_mode: 'local',
        })
        .returning('*');
    }

    const mainRepoPathResolved = resolveRepoPath(repo);
    let hasBaguetteConfig = false;
    const tmpId = `_check_${Date.now()}`;
    const tmpWorktree = path.join(REPOS_DIR, repo.stripped_name, 'sessions', tmpId);
    try {
      await fs.promises.mkdir(path.dirname(tmpWorktree), { recursive: true });
      await execFileAsync('git', ['worktree', 'add', '--detach', tmpWorktree, defaultBranch], {
        cwd: mainRepoPathResolved,
        stdio: 'pipe',
      });
      const config = await loadBaguetteConfig(tmpWorktree);
      if (config) hasBaguetteConfig = true;
      await execFileAsync('git', ['worktree', 'remove', '--force', tmpWorktree], {
        cwd: mainRepoPathResolved,
        stdio: 'pipe',
      });
    } catch {
      await fs.promises.rm(tmpWorktree, { recursive: true, force: true }).catch(() => {});
    }

    await db('user_repos')
      .insert({ user_id: params.user.id, repo_id: repo.id, show_in_all_sessions: 1 })
      .onConflict(['user_id', 'repo_id'])
      .ignore();

    return { repo, hasBaguetteConfig };
  }
}

const reposHooks = {
  before: {
    all: [requireUser],
    findAll: [requireAdmin],
    remove: [requireAdmin],
    patch: [
      requireLinkedUserRepo,
      serializeAgentFixedPushBranchesOnWrite,
      only(WRITABLE_REPO_FIELDS),
    ],
  },
  after: {
    patch: [formatReposResult],
  },
};

export function registerReposService(app, path = 'repos') {
  const options = {
    Model: app.get('db'),
    name: 'repos',
    id: 'id',
    paginate: false,
  };
  app.use(path, new ReposService(options), {
    methods: [
      'find',
      'get',
      'patch',
      'create',
      'remove',
      'findRemote',
      'findPublicRemote',
      'findOrgs',
      'branches',
      'refresh',
      'findAll',
      'unlink',
      'createLocal',
    ],
  });
  app.service(path).hooks(reposHooks);
}
