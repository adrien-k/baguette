import crypto from 'crypto';
import * as cache from '../../lib/cache.js';
import { githubFetch } from '../github-api.js';

/**
 * Cache scope for a user's GitHub lists. Keyed by user id rather than by the token value so
 * cached lists survive a token being rotated or re-issued.
 */
export function cacheScopeForUser(user) {
  return user?.id ? `u${user.id}` : 'anonymous';
}

function repoHash(repoFullName) {
  return crypto.createHash('sha256').update(repoFullName).digest('hex');
}

/**
 * Generic paginated GitHub API fetch.
 * @param {string} url    Base URL (without page param)
 * @param {string} token  GitHub token
 * @param {(item: object) => T} mapFn  Transform each response item
 * @param {{ itemsKey?: string }} [opts]  itemsKey unwraps envelope responses such as
 *   `/user/installations` ({ total_count, installations: [...] }), which return an object
 *   rather than a bare array.
 * @returns {Promise<T[]>}
 */
async function fetchAllPages(url, token, mapFn, { itemsKey } = {}) {
  const results = [];
  const separator = url.includes('?') ? '&' : '?';
  let page = 1;
  while (true) {
    const res = await githubFetch(`${url}${separator}per_page=100&page=${page}`, { token });
    if (!res.ok) break;
    const body = await res.json();
    const data = itemsKey ? body?.[itemsKey] : body;
    if (!Array.isArray(data) || data.length === 0) break;
    for (const item of data) results.push(mapFn(item));
    if (data.length < 100) break;
    page++;
  }
  return results;
}

const mapRepo = (r) => ({
  full_name: r.full_name,
  description: r.description,
  private: r.private,
  default_branch: r.default_branch,
});

const GITHUB_REPO_FULL_NAME_RE = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

function isResolvablePublicRepoFullName(fullName) {
  if (!GITHUB_REPO_FULL_NAME_RE.test(fullName)) return false;
  const [owner, repo] = fullName.split('/');
  if (!owner || !repo) return false;
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return false;
  return true;
}

/** Quote user text so it cannot inject GitHub search qualifiers. */
function quoteGithubSearchFragment(text) {
  const stripped = text.replaceAll('"', '').trim();
  if (!stripped) return null;
  return `"${stripped}"`;
}

async function githubJsonOrThrow(res, context) {
  if (res.ok) return res.json();
  const text = await res.text();
  throw new Error(`${context}: ${res.status} ${text}`);
}

/** Resolve a public GitHub repo by exact `owner/repo` (null when private or missing). */
export async function fetchPublicRepoByFullName(token, fullName) {
  if (!isResolvablePublicRepoFullName(fullName)) return null;
  const res = await githubFetch(`https://api.github.com/repos/${fullName}`, { token });
  if (res.status === 404) return null;
  const data = await githubJsonOrThrow(res, `GitHub repos/${fullName}`);
  if (typeof data.full_name !== 'string' || !data.full_name) return null;
  if (data.private) return null;
  return mapRepo(data);
}

/** Search public repositories on GitHub by name fragment (requires a non-empty query). */
export async function searchPublicRepositories(token, query) {
  const q = query.trim();
  if (!q || q.length < 2) return [];
  const fragment = quoteGithubSearchFragment(q);
  if (!fragment) return [];
  const res = await githubFetch(
    `https://api.github.com/search/repositories?${new URLSearchParams({
      q: `${fragment} in:name is:public`,
      sort: 'stars',
      per_page: '20',
    })}`,
    { token }
  );
  if (res.status === 422) return [];
  const data = await githubJsonOrThrow(res, 'GitHub search/repositories');
  return (data.items ?? []).filter((r) => !r.private).map(mapRepo);
}

/** Search public GitHub repos by name or exact `owner/repo` (up to 20 results). */
export async function findPublicRemoteRepos(token, { query = '', org = '' } = {}) {
  const q = query.trim();
  if (!q || !token) return [];

  const orgPrefix = org ? `${org.toLowerCase()}/` : '';
  const seen = new Set();
  const results = [];

  const maybeAdd = (repo) => {
    if (!repo || repo.private || typeof repo.full_name !== 'string' || !repo.full_name) return;
    const key = repo.full_name.toLowerCase();
    if (seen.has(key)) return;
    if (orgPrefix && !key.startsWith(orgPrefix)) return;
    seen.add(key);
    results.push(repo);
  };

  if (isResolvablePublicRepoFullName(q)) {
    const exact = await fetchPublicRepoByFullName(token, q);
    maybeAdd(exact);
  }

  if (q.length >= 2) {
    const searchResults = await searchPublicRepositories(token, q);
    for (const repo of searchResults) maybeAdd(repo);
  }

  return results.slice(0, 20);
}

// Refreshing installation and repo lists is manual, so we can cache them indefinitely
const REPOS_CACHE_TTL = Infinity;

/**
 * GitHub App installations the signed-in user can see, one per account (personal or org) the App
 * is installed on.
 */
export function listUserInstallations(token, scope) {
  return cache.fetch(`github-installations-${scope}`, REPOS_CACHE_TTL, () =>
    fetchAllPages(
      'https://api.github.com/user/installations',
      token,
      (i) => ({
        id: i.id,
        login: i.account?.login,
        avatar_url: i.account?.avatar_url,
        account_type: i.account?.type,
      }),
      { itemsKey: 'installations' }
    )
  );
}

/**
 * Repos the user selected when installing the App on a given account. This is what makes
 * single-repo access work: GitHub only returns the repos granted to that installation.
 */
export function listInstallationRepos(token, scope, installationId) {
  return cache.fetch(`github-repos-${scope}-installation-${installationId}`, REPOS_CACHE_TTL, () =>
    fetchAllPages(
      `https://api.github.com/user/installations/${installationId}/repositories`,
      token,
      mapRepo,
      { itemsKey: 'repositories' }
    )
  );
}

/** Repos visible to a personal access token (Settings → GitHub token override). */
export function listUserReposForPicker(token, scope) {
  return cache.fetch(`github-user-repos-${scope}`, REPOS_CACHE_TTL, () =>
    fetchAllPages(
      'https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member&sort=updated',
      token,
      mapRepo
    )
  );
}

export function orgLoginsFromRepos(repos) {
  const logins = new Set();
  for (const r of repos) {
    const login = r.full_name?.split('/')[0];
    if (login) logins.add(login);
  }
  return [...logins].sort((a, b) => a.localeCompare(b));
}

const BRANCHES_CACHE_TTL = 60;
export function listBranches(token, scope, repoFullName) {
  return cache.fetch(`github-branches-${scope}-${repoHash(repoFullName)}`, BRANCHES_CACHE_TTL, () =>
    fetchAllPages(`https://api.github.com/repos/${repoFullName}/branches`, token, (b) => b.name)
  );
}

export function clearReposCache(scope) {
  return cache.clearByPrefix(`github-repos-${scope}-`);
}

export function clearUserReposPickerCache(scope) {
  return cache.clearByPrefix(`github-user-repos-${scope}`);
}

export function clearInstallationsCache(scope) {
  return cache.clearByPrefix(`github-installations-${scope}`);
}

export function clearBranchesCache(scope) {
  return cache.clearByPrefix(`github-branches-${scope}-`);
}

export async function listRepoTags(token, repoFullName) {
  const res = await githubFetch(`https://api.github.com/repos/${repoFullName}/tags?per_page=50`, {
    token,
  });
  if (!res.ok) throw new Error(`GitHub API error: ${await res.text()}`);
  const tags = await res.json();
  return tags.map((t) => ({ name: t.name, sha: t.commit?.sha }));
}
