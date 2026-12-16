/**
 * Integration tests for the repos Feathers service.
 *
 * - find: returns registered repos from DB with session_count and exists_on_fs
 * - findRemote: returns GitHub repos (mocked)
 * - branches: returns branches for a repo (mocked)
 * - create: registers a repo via ensureMainClone (mocked); revives soft-deleted repos
 * - remove: soft-deletes a repo and its active sessions
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { feathers } from 'feathers';
import { createTestDb } from '../../test-utils/db.js';
import { registerReposService } from '../feathers/repos.service.js';
import { registerUsersService } from '../feathers/users.service.js';
import { encrypt } from '../../lib/encrypt.js';

vi.mock('../agent-settings.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getGithubToken: vi.fn((user) => user?.github_token || user?.access_token || null),
  };
});

vi.mock('../github.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    listUserInstallations: vi.fn(),
    listInstallationRepos: vi.fn(),
    listUserReposForPicker: vi.fn(),
    cacheScopeForUser: vi.fn((user) => `u${user?.id}`),
    clearReposCache: vi.fn(),
    clearUserReposPickerCache: vi.fn(),
    clearInstallationsCache: vi.fn(),
    clearBranchesCache: vi.fn(),
    listBranches: vi.fn(),
    ensureMainClone: vi.fn(),
    initLocalRepo: vi.fn(),
    toStrippedName: vi.fn(
      (name) =>
        name
          .replace(/\//g, '-')
          .replace(/[^a-zA-Z0-9-]/g, '')
          .replace(/-+/g, '-')
          .replace(/^-|-$/g, '') || 'repo'
    ),
    findPublicRemoteRepos: vi.fn(async () => []),
  };
});

import {
  listUserInstallations,
  listInstallationRepos,
  listUserReposForPicker,
  clearReposCache,
  clearUserReposPickerCache,
  clearInstallationsCache,
  clearBranchesCache,
  listBranches,
  ensureMainClone,
  initLocalRepo,
  findPublicRemoteRepos,
} from '../github.js';

const db = createTestDb();

const adminUser = { id: null, access_token: 'gh_token_admin' };
const regularUser = { id: null, access_token: 'gh_token_user' };
const params = (user) => ({ provider: 'rest', user });
const unauthParams = { provider: 'rest' };
/** Cache scope the service derives for a user (see cacheScopeForUser). */
const scope = (user = regularUser) => `u${user.id}`;

const removeByRepoId = vi.fn().mockResolvedValue(undefined);

/** `repos.find` scopes by user_repos; link alice to a repo id after inserting repos. */
function linkAliceToRepo(repoId) {
  return db('user_repos').insert({ user_id: regularUser.id, repo_id: repoId });
}

function makeApp(dbRef) {
  const app = feathers();
  app.set('db', dbRef);
  app.use('sessions', { removeByRepoId }, { methods: ['removeByRepoId'] });
  registerUsersService(app);
  registerReposService(app);
  return app;
}

let app;

beforeEach(async () => {
  vi.clearAllMocks();

  await db('users').insert([
    { github_id: 1, username: 'admin', status: 'approved', admin: 1 },
    { github_id: 2, username: 'alice', status: 'approved', admin: 0 },
  ]);
  const admin = await db('users').where({ username: 'admin' }).first();
  const alice = await db('users').where({ username: 'alice' }).first();
  adminUser.id = admin.id;
  adminUser.admin = admin.admin;
  regularUser.id = alice.id;
  regularUser.admin = alice.admin;

  app = makeApp(db);
  await app.setup();
});

// ---------------------------------------------------------------------------
// find — registered repos from DB
// ---------------------------------------------------------------------------

describe('Repos service - find', () => {
  it('returns an empty array when no repos are registered', async () => {
    const result = await app.service('repos').find(params(regularUser));
    expect(result).toEqual([]);
  });

  it('returns registered repos with session_count and exists_on_fs', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/foo',
      repo_path: '/nonexistent/path',
      stripped_name: 'alice-foo',
    });
    await linkAliceToRepo(repoId);

    const result = await app.service('repos').find(params(regularUser));
    expect(result).toHaveLength(1);
    const repo = result[0];
    expect(repo.full_name).toBe('alice/foo');
    expect(repo.session_count).toBe(0);
    expect(repo.exists_on_fs).toBe(false);
    expect(repo.access_mode).toBe('github');
  });

  it('counts only non-deleted sessions', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/foo',
      repo_path: '/nonexistent',
      stripped_name: 'alice-foo',
    });
    await linkAliceToRepo(repoId);
    await db('sessions').insert([
      {
        user_id: adminUser.id,
        repo_id: repoId,
        repo_full_name: 'alice/foo',
        base_branch: 'main',
        initial_prompt: 'p1',
        short_id: 'a1',
        status: 'stopped',
      },
      {
        user_id: adminUser.id,
        repo_id: repoId,
        repo_full_name: 'alice/foo',
        base_branch: 'main',
        initial_prompt: 'p2',
        short_id: 'a2',
        status: 'stopped',
      },
      {
        user_id: adminUser.id,
        repo_id: repoId,
        repo_full_name: 'alice/foo',
        base_branch: 'main',
        initial_prompt: 'p3',
        short_id: 'a3',
        status: 'stopped',
        archived_at: new Date().toISOString(),
      },
    ]);

    const result = await app.service('repos').find(params(regularUser));
    expect(Number(result[0].session_count)).toBe(2);
  });

  it('excludes soft-deleted repos', async () => {
    const [activeId] = await db('repos').insert({
      full_name: 'alice/active',
      repo_path: '/p1',
      stripped_name: 'alice-active',
    });
    await linkAliceToRepo(activeId);
    await db('repos').insert({
      full_name: 'alice/gone',
      repo_path: '/p2',
      stripped_name: 'alice-gone',
      deleted_at: new Date().toISOString(),
    });

    const result = await app.service('repos').find(params(regularUser));
    expect(result).toHaveLength(1);
    expect(result[0].full_name).toBe('alice/active');
  });

  it('orders repos by full_name', async () => {
    const [zorgId] = await db('repos').insert({
      full_name: 'zorg/repo',
      repo_path: '/p1',
      stripped_name: 'zorg-repo',
    });
    const [alphaId] = await db('repos').insert({
      full_name: 'alpha/repo',
      repo_path: '/p2',
      stripped_name: 'alpha-repo',
    });
    await linkAliceToRepo(zorgId);
    await linkAliceToRepo(alphaId);

    const result = await app.service('repos').find(params(regularUser));
    expect(result[0].full_name).toBe('alpha/repo');
    expect(result[1].full_name).toBe('zorg/repo');
  });

  it('unauthenticated find is rejected', async () => {
    await expect(app.service('repos').find(unauthParams)).rejects.toThrow('Not authenticated');
  });

  it('includes user_repo_id for linked repos', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/linked',
      stripped_name: 'alice-linked',
      repo_path: '/nonexistent',
    });
    await linkAliceToRepo(repoId);
    const result = await app.service('repos').find(params(regularUser));
    const repo = result.find((r) => r.full_name === 'alice/linked');
    expect(repo.user_repo_id).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// findOrgs / findRemote — repos come from GitHub App installations, not from the whole account
// ---------------------------------------------------------------------------

describe('Repos service - findOrgs', () => {
  it('lists the accounts the App is installed on', async () => {
    listUserInstallations.mockResolvedValue([
      { id: 42, login: 'alice', avatar_url: 'https://example.com/a.png', account_type: 'User' },
      {
        id: 43,
        login: 'myorg',
        avatar_url: 'https://example.com/o.png',
        account_type: 'Organization',
      },
    ]);

    const result = await app.service('repos').findOrgs({}, params(regularUser));

    expect(listUserInstallations).toHaveBeenCalledWith('gh_token_user', scope());
    expect(result).toEqual([
      { login: 'alice', name: 'alice', avatar_url: 'https://example.com/a.png' },
      { login: 'myorg', name: 'myorg', avatar_url: 'https://example.com/o.png' },
    ]);
  });

  it('returns an empty list when the App is not installed anywhere', async () => {
    listUserInstallations.mockResolvedValue([]);

    expect(await app.service('repos').findOrgs({}, params(regularUser))).toEqual([]);
  });

  it('unauthenticated findOrgs is rejected', async () => {
    await expect(app.service('repos').findOrgs({}, unauthParams)).rejects.toThrow(
      'Not authenticated'
    );
    expect(listUserInstallations).not.toHaveBeenCalled();
  });

  it('lists orgs from PAT-visible repos when github_token is set', async () => {
    await db('users')
      .where({ id: regularUser.id })
      .update({ github_token_encrypted: encrypt('ghp_pat_override') });
    listUserReposForPicker.mockResolvedValue([
      { full_name: 'pat-org/alpha', private: false },
      { full_name: 'other/one', private: true },
    ]);

    const result = await app.service('repos').findOrgs({}, params({ id: regularUser.id }));

    expect(listUserReposForPicker).toHaveBeenCalledWith('ghp_pat_override', scope());
    expect(listUserInstallations).not.toHaveBeenCalled();
    expect(result).toEqual([
      { login: 'other', name: 'other', avatar_url: null },
      { login: 'pat-org', name: 'pat-org', avatar_url: null },
    ]);
  });
});

describe('Repos service - findRemote', () => {
  it('returns only the repos granted to that installation', async () => {
    listUserInstallations.mockResolvedValue([{ id: 42, login: 'myorg' }]);
    listInstallationRepos.mockResolvedValue([{ full_name: 'myorg/only-this-one', private: true }]);

    const result = await app.service('repos').findRemote({ org: 'myorg' }, params(regularUser));

    expect(listInstallationRepos).toHaveBeenCalledWith('gh_token_user', scope(), 42);
    expect(result).toEqual({
      repos: [{ full_name: 'myorg/only-this-one', private: true }],
      has_more: false,
    });
  });

  it('returns nothing for an account with no installation', async () => {
    listUserInstallations.mockResolvedValue([{ id: 42, login: 'myorg' }]);

    const result = await app.service('repos').findRemote({ org: 'other' }, params(regularUser));

    expect(listInstallationRepos).not.toHaveBeenCalled();
    expect(result).toEqual({ repos: [], has_more: false });
  });

  it('filters by query', async () => {
    listUserInstallations.mockResolvedValue([{ id: 42, login: 'myorg' }]);
    listInstallationRepos.mockResolvedValue([
      { full_name: 'myorg/alpha', private: false },
      { full_name: 'myorg/beta', private: false },
    ]);

    const result = await app
      .service('repos')
      .findRemote({ org: 'myorg', query: 'alp' }, params(regularUser));

    expect(findPublicRemoteRepos).not.toHaveBeenCalled();
    expect(result.repos).toEqual([{ full_name: 'myorg/alpha', private: false }]);
  });

  it('unauthenticated findRemote is rejected', async () => {
    await expect(app.service('repos').findRemote('foo', unauthParams)).rejects.toThrow(
      'Not authenticated'
    );
    expect(listUserInstallations).not.toHaveBeenCalled();
  });

  it('filters PAT-visible repos by org and query', async () => {
    await db('users')
      .where({ id: regularUser.id })
      .update({ github_token_encrypted: encrypt('ghp_pat_override') });
    listUserReposForPicker.mockResolvedValue([
      { full_name: 'pat-org/alpha', private: false },
      { full_name: 'pat-org/beta', private: false },
      { full_name: 'other/one', private: true },
    ]);

    const result = await app
      .service('repos')
      .findRemote({ org: 'pat-org', query: 'alp' }, params({ id: regularUser.id }));

    expect(listUserReposForPicker).toHaveBeenCalledWith('ghp_pat_override', scope());
    expect(listUserInstallations).not.toHaveBeenCalled();
    expect(result).toEqual({
      repos: [{ full_name: 'pat-org/alpha', private: false }],
      has_more: false,
    });
  });
});

describe('Repos service - findPublicRemote', () => {
  it('returns public repos from GitHub search', async () => {
    findPublicRemoteRepos.mockResolvedValueOnce([{ full_name: 'torvalds/linux', private: false }]);

    const result = await app
      .service('repos')
      .findPublicRemote({ query: 'linux' }, params(regularUser));

    expect(findPublicRemoteRepos).toHaveBeenCalledWith('gh_token_user', {
      query: 'linux',
      org: '',
    });
    expect(result).toEqual({
      repos: [{ full_name: 'torvalds/linux', private: false }],
      has_more: false,
    });
  });

  it('unauthenticated findPublicRemote is rejected', async () => {
    await expect(
      app.service('repos').findPublicRemote({ query: 'x' }, unauthParams)
    ).rejects.toThrow('Not authenticated');
    expect(findPublicRemoteRepos).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// refresh — clear cache
// ---------------------------------------------------------------------------

describe('Repos service - refresh', () => {
  it('clears repos and branches cache for the token', async () => {
    const result = await app.service('repos').refresh({}, params(regularUser));

    expect(clearReposCache).toHaveBeenCalledWith(scope());
    expect(clearUserReposPickerCache).toHaveBeenCalledWith(scope());
    expect(clearInstallationsCache).toHaveBeenCalledWith(scope());
    expect(clearBranchesCache).toHaveBeenCalledWith(scope());
    expect(result).toEqual({ ok: true });
  });

  it('unauthenticated refresh is rejected', async () => {
    await expect(app.service('repos').refresh({}, unauthParams)).rejects.toThrow(
      'Not authenticated'
    );
    expect(clearReposCache).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// branches — GitHub API
// ---------------------------------------------------------------------------

describe('Repos service - branches', () => {
  it('returns branches for a given repo', async () => {
    const mockBranches = ['main', 'dev', 'feature/xyz'];
    listBranches.mockResolvedValue(mockBranches);

    const result = await app.service('repos').branches('alice/foo', params(regularUser));

    expect(listBranches).toHaveBeenCalledWith('gh_token_user', scope(), 'alice/foo');
    expect(result).toEqual({ branches: mockBranches });
  });

  it('unauthenticated branches call is rejected', async () => {
    await expect(app.service('repos').branches('alice/foo', unauthParams)).rejects.toThrow(
      'Not authenticated'
    );
    expect(listBranches).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// create — register a repo via ensureMainClone
// ---------------------------------------------------------------------------

describe('Repos service - create', () => {
  it('admin creates a repo via ensureMainClone and returns the result', async () => {
    ensureMainClone.mockReturnValue('/repos/alice-new/main');

    const result = await app.service('repos').create({ full_name: 'alice/new' }, params(adminUser));

    expect(ensureMainClone).toHaveBeenCalledWith(
      expect.objectContaining({ full_name: 'alice/new', stripped_name: 'alice-new' }),
      'gh_token_admin'
    );
    expect(result.repo.full_name).toBe('alice/new');
    expect(result.repo.stripped_name).toBe('alice-new');
    expect(result.repo.access_mode).toBe('github');
    expect(result.repo.origin).toBe('https://github.com/alice/new.git');
    expect(result.hasBaguetteConfig).toBe(false);
  });

  it('revives a soft-deleted repo when recreating with the same full_name', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/myrepo',
      repo_path: '/nonexistent',
      stripped_name: 'alice-myrepo',
      deleted_at: new Date().toISOString(),
    });

    ensureMainClone.mockReturnValue('/repos/alice-myrepo/main');

    await app.service('repos').create({ full_name: 'alice/myrepo' }, params(adminUser));

    const repo = await db('repos').where({ id: repoId }).first();
    expect(repo.deleted_at).toBeNull();
  });

  it('any authenticated user can create a repo', async () => {
    ensureMainClone.mockReturnValue('/repos/alice-new/main');
    const result = await app
      .service('repos')
      .create({ full_name: 'alice/new' }, params(regularUser));
    expect(ensureMainClone).toHaveBeenCalledWith(
      expect.objectContaining({ full_name: 'alice/new' }),
      'gh_token_user'
    );
    expect(result.repo.full_name).toBe('alice/new');
  });

  it('unauthenticated create is rejected', async () => {
    await expect(
      app.service('repos').create({ full_name: 'alice/new' }, unauthParams)
    ).rejects.toThrow('Not authenticated');
    expect(ensureMainClone).not.toHaveBeenCalled();
  });
});

describe('Repos service - createLocal', () => {
  it('sets access_mode local and a null origin', async () => {
    initLocalRepo.mockResolvedValue('/repos/scratch/main');
    const result = await app.service('repos').createLocal({ name: 'scratch' }, params(regularUser));
    expect(initLocalRepo).toHaveBeenCalled();
    expect(result.repo.full_name).toBe('scratch');
    expect(result.repo.access_mode).toBe('local');
    expect(result.repo.origin).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// findAll — instance-wide repo list (admin only)
// ---------------------------------------------------------------------------

describe('Repos service - findAll', () => {
  it('admin can list all repos', async () => {
    await db('repos').insert({
      full_name: 'alice/foo',
      repo_path: '/nonexistent/path',
      stripped_name: 'alice-foo',
    });
    const result = await app.service('repos').findAll(null, params(adminUser));
    expect(result).toHaveLength(1);
    expect(result[0].full_name).toBe('alice/foo');
    expect(result[0].users).toEqual([]);
  });

  it('includes linked users with id, username, and avatar_url', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'acme/app',
      repo_path: '/nonexistent/path',
      stripped_name: 'acme-app',
    });
    await db('users').where({ id: adminUser.id }).update({
      avatar_url: 'https://example.com/admin.png',
    });
    await db('users').where({ id: regularUser.id }).update({
      avatar_url: 'https://example.com/alice.png',
    });
    await db('user_repos').insert([
      { user_id: adminUser.id, repo_id: repoId },
      { user_id: regularUser.id, repo_id: repoId },
    ]);

    const result = await app.service('repos').findAll(null, params(adminUser));
    expect(result).toHaveLength(1);
    expect(result[0].session_count).toBe(0);
    expect(result[0].exists_on_fs).toBe(false);
    expect(result[0].users).toEqual([
      { id: adminUser.id, username: 'admin', avatar_url: 'https://example.com/admin.png' },
      { id: regularUser.id, username: 'alice', avatar_url: 'https://example.com/alice.png' },
    ]);
  });

  it('non-admin cannot findAll', async () => {
    await expect(app.service('repos').findAll(null, params(regularUser))).rejects.toThrow(
      /Admin required|Forbidden/
    );
  });
});

// ---------------------------------------------------------------------------
// remove — soft-delete repo and its sessions
// ---------------------------------------------------------------------------

describe('Repos service - remove', () => {
  it('admin soft-deletes a repo with no sessions', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/old',
      repo_path: '/nonexistent',
      stripped_name: 'alice-old',
    });

    const result = await app.service('repos').remove(repoId, params(adminUser));

    expect(result).toEqual({ ok: true });
    const row = await db('repos').where({ id: repoId }).first();
    expect(row).toBeTruthy();
    expect(row.deleted_at).toBeTruthy();
  });

  it('delegates session cleanup to sessions service before soft-deleting the repo', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/old',
      repo_path: '/nonexistent',
      stripped_name: 'alice-old',
    });

    await app.service('repos').remove(repoId, params(adminUser));

    expect(removeByRepoId).toHaveBeenCalledWith(repoId, {});

    const repo = await db('repos').where({ id: repoId }).first();
    expect(repo.deleted_at).toBeTruthy();
  });

  it('throws NotFound for an unknown repo id', async () => {
    await expect(app.service('repos').remove(99999, params(adminUser))).rejects.toBeNotFoundError();
  });

  it('non-admin cannot remove a repo instance-wide', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/old',
      repo_path: '/nonexistent',
      stripped_name: 'alice-old',
    });
    await expect(app.service('repos').remove(repoId, params(regularUser))).rejects.toThrow(
      /Admin required|Forbidden/
    );
  });

  it('unauthenticated remove is rejected', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/old',
      repo_path: '/nonexistent',
      stripped_name: 'alice-old',
    });
    await expect(app.service('repos').remove(repoId, unauthParams)).rejects.toThrow(
      'Not authenticated'
    );
  });
});

// ---------------------------------------------------------------------------
// Soft-delete cycle tests
// ---------------------------------------------------------------------------

describe('Repos service - soft-delete lifecycle', () => {
  it('delegates session cleanup to sessions service and soft-deletes the repo', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/proj',
      repo_path: '/nonexistent',
      stripped_name: 'alice-proj',
    });

    await app.service('repos').remove(repoId, params(adminUser));

    expect(removeByRepoId).toHaveBeenCalledWith(repoId, {});

    const repo = await db('repos').where({ id: repoId }).first();
    expect(repo).toBeTruthy();
    expect(repo.deleted_at).toBeTruthy();
  });

  it('reviving a soft-deleted repo does not touch sessions', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/revival',
      repo_path: '/nonexistent',
      stripped_name: 'alice-revival',
    });

    await app.service('repos').remove(repoId, params(adminUser));
    expect(removeByRepoId).toHaveBeenCalledTimes(1);

    // Revive by recreating with same full_name
    ensureMainClone.mockReturnValue('/repos/alice-revival/main');
    await app.service('repos').create({ full_name: 'alice/revival' }, params(adminUser));

    // Repo is revived, removeByRepoId not called again
    const repo = await db('repos').where({ id: repoId }).first();
    expect(repo.deleted_at).toBeNull();
    expect(removeByRepoId).toHaveBeenCalledTimes(1);
  });
});

describe('Repos service - get', () => {
  it('any authenticated user can get a repo by id', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/project',
      repo_path: '/nonexistent',
      stripped_name: 'alice-project',
    });

    const result = await app.service('repos').get(repoId, params(regularUser));
    expect(result.id).toBe(repoId);
    expect(result.full_name).toBe('alice/project');
  });

  it('returns 404 for an unknown repo id', async () => {
    await expect(app.service('repos').get(99999, params(regularUser))).rejects.toBeNotFoundError();
  });

  it('unauthenticated get is rejected', async () => {
    await expect(app.service('repos').get(1, unauthParams)).rejects.toThrow('Not authenticated');
  });
});

describe('Repos service - patch', () => {
  it('linked user can patch agent_fixed_push_branches', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/project',
      repo_path: '/nonexistent',
      stripped_name: 'alice-project',
    });
    await linkAliceToRepo(repoId);

    const result = await app
      .service('repos')
      .patch(repoId, { agent_fixed_push_branches: ['development', 'main'] }, params(regularUser));
    expect(result.agent_fixed_push_branches).toEqual(['development', 'main']);
    const row = await db('repos').where({ id: repoId }).first();
    expect(JSON.parse(row.agent_fixed_push_branches)).toEqual(['development', 'main']);
  });

  it('rejects patch when the user is not linked to the repo', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/unlinked',
      repo_path: '/nonexistent',
      stripped_name: 'alice-unlinked',
    });
    await expect(
      app
        .service('repos')
        .patch(repoId, { agent_fixed_push_branches: ['development'] }, params(regularUser))
    ).rejects.toBeNotFoundError();
  });

  it('unauthenticated patch is rejected', async () => {
    const [repoId] = await db('repos').insert({
      full_name: 'alice/project',
      repo_path: '/nonexistent',
      stripped_name: 'alice-project',
    });
    await expect(
      app
        .service('repos')
        .patch(repoId, { agent_fixed_push_branches: ['development'] }, unauthParams)
    ).rejects.toThrow('Not authenticated');
  });
});
