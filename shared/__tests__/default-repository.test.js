import { describe, expect, it } from 'vitest';
import {
  resolveBuilderDefaultTargetScope,
  usesLatestSessionForDefaultRepo,
} from '../default-repository.js';
import { GLOBAL_SCOPE } from '../session-scope.js';

const repos = [
  { id: 1, full_name: 'acme/widgets' },
  { id: 2, full_name: 'acme/gadgets' },
];

describe('usesLatestSessionForDefaultRepo', () => {
  it('is true when default_repo_id is unset', () => {
    expect(usesLatestSessionForDefaultRepo(null)).toBe(true);
    expect(usesLatestSessionForDefaultRepo(undefined)).toBe(true);
  });

  it('is false when a repo is pinned', () => {
    expect(usesLatestSessionForDefaultRepo(1)).toBe(false);
  });
});

describe('resolveBuilderDefaultTargetScope', () => {
  it('uses pinned repo when default_repo_id is set', () => {
    expect(
      resolveBuilderDefaultTargetScope({
        defaultRepoId: 2,
        linkedRepos: repos,
        latestSession: { repo_id: 1, is_global: false },
      })
    ).toBe('acme/gadgets');
  });

  it('falls back to global when pinned repo is not linked', () => {
    expect(
      resolveBuilderDefaultTargetScope({
        defaultRepoId: 99,
        linkedRepos: repos,
        latestSession: { repo_id: 1, is_global: false },
      })
    ).toBe(GLOBAL_SCOPE);
  });

  it('uses latest session repo when default is last-used', () => {
    expect(
      resolveBuilderDefaultTargetScope({
        defaultRepoId: null,
        linkedRepos: repos,
        latestSession: { repo_id: 1, is_global: false },
      })
    ).toBe('acme/widgets');
  });

  it('uses global when latest session is global or has no repo', () => {
    expect(
      resolveBuilderDefaultTargetScope({
        defaultRepoId: null,
        linkedRepos: repos,
        latestSession: { repo_id: null, is_global: true },
      })
    ).toBe(GLOBAL_SCOPE);
    expect(
      resolveBuilderDefaultTargetScope({
        defaultRepoId: null,
        linkedRepos: repos,
        latestSession: { is_global: true },
      })
    ).toBe(GLOBAL_SCOPE);
  });
});
