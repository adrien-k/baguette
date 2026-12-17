import { describe, it, expect } from 'vitest';
import {
  mergeSessionsListQuery,
  sessionMatchesListQuery,
  sessionMatchesSearchQuery,
  sessionsListQueryFromPath,
} from '../session-list-query.js';

describe('sessionsListQueryFromPath', () => {
  it('uses all_sessions on / and /sessions/…', () => {
    expect(sessionsListQueryFromPath('/')).toEqual({
      include_archived: true,
      include_loop_runs: true,
      all_sessions: true,
    });
    expect(sessionsListQueryFromPath('/sessions/abc')).toMatchObject({
      include_archived: true,
      include_loop_runs: true,
      all_sessions: true,
    });
  });

  it('scopes global and repo routes', () => {
    expect(sessionsListQueryFromPath('/global')).toEqual({
      include_archived: true,
      include_loop_runs: true,
      is_global: true,
    });
    expect(sessionsListQueryFromPath('/repos/12/sessions/abc')).toEqual({
      include_archived: true,
      include_loop_runs: true,
      repo_id: 12,
    });
  });

  it('treats /loops like the matching agents scope for session queries', () => {
    expect(sessionsListQueryFromPath('/loops')).toMatchObject({
      all_sessions: true,
      include_archived: true,
      include_loop_runs: true,
    });
    expect(sessionsListQueryFromPath('/global/loops')).toMatchObject({ is_global: true });
    expect(sessionsListQueryFromPath('/repos/4/loops/7')).toMatchObject({ repo_id: 4 });
  });

  it('uses shared list_scope on /shared routes', () => {
    expect(sessionsListQueryFromPath('/shared')).toEqual({
      include_archived: true,
      include_loop_runs: true,
      all_sessions: true,
      list_scope: 'shared',
    });
    expect(sessionsListQueryFromPath('/shared/sessions/abc')).toMatchObject({
      all_sessions: true,
      list_scope: 'shared',
    });
    expect(sessionsListQueryFromPath('/shared/loops')).toMatchObject({
      all_sessions: true,
      list_scope: 'shared',
    });
  });
});

describe('mergeSessionsListQuery', () => {
  it('overlays hide toggles and search on the path query', () => {
    const pathQuery = sessionsListQueryFromPath('/');
    expect(
      mergeSessionsListQuery(pathQuery, {
        q: '  foo  ',
        hideLoops: true,
        hideArchived: true,
        hideBots: true,
      })
    ).toEqual({
      all_sessions: true,
      include_archived: false,
      include_loop_runs: false,
      include_integration_sessions: false,
      q: 'foo',
    });
  });

  it('does not disable integration sessions when path is already scoped to an integration', () => {
    const pathQuery = sessionsListQueryFromPath('/integrations/5');
    expect(mergeSessionsListQuery(pathQuery, { hideBots: true })).toEqual({
      include_archived: true,
      include_loop_runs: true,
      integration_id: 5,
    });
  });
});

describe('sessionMatchesSearchQuery', () => {
  it('matches label and initial_prompt case-insensitively', () => {
    expect(sessionMatchesSearchQuery({ label: 'Fix Bug' }, 'bug')).toBe(true);
    expect(sessionMatchesSearchQuery({ initial_prompt: 'Add tests' }, 'add')).toBe(true);
    expect(sessionMatchesSearchQuery({ label: 'Other' }, 'missing')).toBe(false);
  });
});

describe('sessionMatchesListQuery', () => {
  const repos = [
    { id: 1, full_name: 'acme/a', show_in_all_sessions: true },
    { id: 2, full_name: 'acme/hidden', show_in_all_sessions: false },
  ];

  it('filters by q on label and initial_prompt', () => {
    const query = { all_sessions: true, include_archived: true, include_loop_runs: true, q: 'foo' };
    expect(
      sessionMatchesListQuery({ id: 1, label: 'Foo bar', is_global: true }, query, repos)
    ).toBe(true);
    expect(
      sessionMatchesListQuery(
        { id: 2, initial_prompt: 'Do foo thing', is_global: true },
        query,
        repos
      )
    ).toBe(true);
    expect(sessionMatchesListQuery({ id: 3, label: 'Other', is_global: true }, query, repos)).toBe(
      false
    );
  });

  it('hides archived, loop runs, and integration sessions when those flags are off', () => {
    const query = {
      include_archived: false,
      include_loop_runs: false,
      include_integration_sessions: false,
      all_sessions: true,
    };
    expect(sessionMatchesListQuery({ id: 1, is_global: true }, query, repos)).toBe(true);
    expect(
      sessionMatchesListQuery({ id: 2, is_global: true, archived_at: 'x' }, query, repos)
    ).toBe(false);
    expect(sessionMatchesListQuery({ id: 3, is_global: true, loop_id: 9 }, query, repos)).toBe(
      false
    );
    expect(
      sessionMatchesListQuery({ id: 4, is_global: true, integration_id: 7 }, query, repos)
    ).toBe(false);
  });

  it('filters all-sessions visibility and repo / global scope', () => {
    expect(
      sessionMatchesListQuery(
        { repo_id: 2, repo_full_name: 'acme/hidden' },
        { all_sessions: true, include_archived: true, include_loop_runs: true },
        repos
      )
    ).toBe(false);
    expect(
      sessionMatchesListQuery(
        { repo_id: 1, is_global: false },
        { repo_id: 1, include_archived: true, include_loop_runs: true },
        repos
      )
    ).toBe(true);
    expect(
      sessionMatchesListQuery(
        { repo_id: 1, is_global: false },
        { is_global: true, include_archived: true, include_loop_runs: true },
        repos
      )
    ).toBe(false);
  });

  it('filters by list_scope against the current user', () => {
    const alice = { id: 1, user_id: 10, is_shared: 1, is_global: true };
    const bobOwn = { id: 2, user_id: 20, is_shared: 0, is_global: true };
    const query = { all_sessions: true, include_archived: true, include_loop_runs: true };
    expect(
      sessionMatchesListQuery(alice, { ...query, list_scope: 'mine' }, repos, { currentUserId: 20 })
    ).toBe(false);
    expect(
      sessionMatchesListQuery(alice, { ...query, list_scope: 'shared' }, repos, {
        currentUserId: 20,
      })
    ).toBe(true);
    expect(
      sessionMatchesListQuery(alice, { ...query, list_scope: 'shared' }, repos, {
        currentUserId: 10,
      })
    ).toBe(false);
    expect(
      sessionMatchesListQuery(bobOwn, { ...query, list_scope: 'mine' }, repos, {
        currentUserId: 20,
      })
    ).toBe(true);
  });
});
