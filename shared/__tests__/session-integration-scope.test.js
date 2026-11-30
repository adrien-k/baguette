import { describe, it, expect } from 'vitest';
import {
  INTEGRATION_SCOPE_PREFIX,
  integrationScope,
  isIntegrationScope,
  integrationIdFromScope,
  isIntegrationPath,
  integrationIdFromPathname,
  isSessionHomePathname,
  isSessionWorkspacePathname,
  homeUrlForScope,
  sessionUrlForScope,
  sessionHref,
} from '../session-scope.js';
import { isSessionShownInAllSessionsView } from '../session-all-sessions.js';
import { sessionsListQueryFromPath, sessionMatchesListQuery } from '../session-list-query.js';

describe('integration scope helpers', () => {
  it('builds and parses integration scope values', () => {
    expect(INTEGRATION_SCOPE_PREFIX).toBe('__integration__:');
    expect(integrationScope(5)).toBe('__integration__:5');
    expect(integrationScope('12')).toBe('__integration__:12');
    expect(integrationScope(null)).toBeNull();
    expect(integrationScope(undefined)).toBeNull();
    expect(integrationScope('')).toBeNull();

    expect(isIntegrationScope('__integration__:5')).toBe(true);
    expect(isIntegrationScope('__global__')).toBe(false);
    expect(isIntegrationScope(null)).toBe(false);
    expect(isIntegrationScope(5)).toBe(false);

    expect(integrationIdFromScope('__integration__:5')).toBe(5);
    expect(integrationIdFromScope('__integration__:42')).toBe(42);
    expect(integrationIdFromScope('__integration__:abc')).toBeNull();
    expect(integrationIdFromScope('__integration__:')).toBeNull();
    expect(integrationIdFromScope('__global__')).toBeNull();
    expect(integrationIdFromScope(null)).toBeNull();
  });

  it('recognizes and extracts ids from integration pathnames', () => {
    expect(isIntegrationPath('/integrations/5')).toBe(true);
    expect(isIntegrationPath('/integrations/5/sessions/99')).toBe(true);
    expect(isIntegrationPath('/integrations/5/sessions/new')).toBe(true);
    expect(isIntegrationPath('/integrations')).toBe(false);
    expect(isIntegrationPath('/integrations/abc')).toBe(false);
    expect(isIntegrationPath('/integrations/5foo')).toBe(false);
    expect(isIntegrationPath('/global')).toBe(false);
    expect(isIntegrationPath('')).toBe(false);

    expect(integrationIdFromPathname('/integrations/5')).toBe(5);
    expect(integrationIdFromPathname('/integrations/42/sessions/9')).toBe(42);
    expect(integrationIdFromPathname('/integrations/abc')).toBeNull();
    expect(integrationIdFromPathname('/repos/3')).toBeNull();
    expect(integrationIdFromPathname(null)).toBeNull();
  });

  it('updates session home and workspace pathname predicates for integrations', () => {
    expect(isSessionHomePathname('/integrations/5')).toBe(true);
    expect(isSessionHomePathname('/integrations/5/sessions/10')).toBe(false);
    expect(isSessionHomePathname('/integrations')).toBe(false);

    expect(isSessionWorkspacePathname('/integrations/5/sessions/10')).toBe(true);
    expect(isSessionWorkspacePathname('/integrations/5/sessions/new')).toBe(true);
    expect(isSessionWorkspacePathname('/integrations/5')).toBe(false);
    expect(isSessionWorkspacePathname('/integrations/5/sessions/10/extra')).toBe(false);
  });

  it('builds URLs for integration scope and integration sessions', () => {
    expect(homeUrlForScope({ integrationId: 7 })).toBe('/integrations/7');
    expect(homeUrlForScope({ selectedRepo: '__integration__:7' })).toBe('/integrations/7');
    expect(
      homeUrlForScope({ fromAllSessions: false, selectedRepo: '__integration__:7', repoId: 3 })
    ).toBe('/integrations/7');
    expect(homeUrlForScope({ fromAllSessions: true, integrationId: 7 })).toBe('/');
    expect(sessionUrlForScope(15, { integrationId: 7 })).toBe('/integrations/7/sessions/15');
    expect(sessionUrlForScope('new', { selectedRepo: '__integration__:7' })).toBe(
      '/integrations/7/sessions/new'
    );

    expect(sessionHref({ id: 15, is_global: true, integration_id: 7 })).toBe(
      '/integrations/7/sessions/15'
    );
    expect(
      sessionHref({ id: 15, is_global: true, integration_id: 7 }, { fromAllSessions: false })
    ).toBe('/integrations/7/sessions/15');
    expect(
      sessionHref({ id: 15, is_global: true, integration_id: 7 }, { fromAllSessions: true })
    ).toBe('/sessions/15');
  });
});

describe('integration session filter isolation', () => {
  const repos = [
    { id: 1, full_name: 'acme/app', show_in_all_sessions: true },
    { id: 2, full_name: 'acme/hidden', show_in_all_sessions: false },
  ];

  const integrationSession = {
    id: 10,
    user_id: 1,
    is_global: true,
    integration_id: 5,
    repo_id: null,
  };
  const otherIntegrationSession = {
    id: 11,
    user_id: 1,
    is_global: true,
    integration_id: 6,
    repo_id: null,
  };
  const plainGlobalSession = {
    id: 12,
    user_id: 1,
    is_global: true,
    integration_id: null,
    repo_id: null,
  };
  const repoSession = {
    id: 13,
    user_id: 1,
    is_global: false,
    integration_id: null,
    repo_id: 1,
    repo_full_name: 'acme/app',
  };

  it('never shows integration sessions in All sessions view', () => {
    expect(isSessionShownInAllSessionsView(integrationSession, repos)).toBe(false);
    expect(isSessionShownInAllSessionsView(plainGlobalSession, repos)).toBe(true);
    expect(isSessionShownInAllSessionsView(repoSession, repos)).toBe(true);
  });

  it('builds integration_id query from integration paths', () => {
    expect(sessionsListQueryFromPath('/integrations/5')).toEqual({
      include_archived: true,
      include_loop_runs: true,
      integration_id: 5,
    });
    expect(sessionsListQueryFromPath('/integrations/5/sessions/10')).toEqual({
      include_archived: true,
      include_loop_runs: true,
      integration_id: 5,
    });
  });

  it('matches integration sessions only in their own integration query', () => {
    const intQuery = { include_archived: true, include_loop_runs: true, integration_id: 5 };
    expect(sessionMatchesListQuery(integrationSession, intQuery, repos, { currentUserId: 1 })).toBe(
      true
    );
    expect(
      sessionMatchesListQuery(otherIntegrationSession, intQuery, repos, { currentUserId: 1 })
    ).toBe(false);
    expect(sessionMatchesListQuery(plainGlobalSession, intQuery, repos, { currentUserId: 1 })).toBe(
      false
    );
    expect(sessionMatchesListQuery(repoSession, intQuery, repos, { currentUserId: 1 })).toBe(false);
  });

  it('excludes integration sessions from All sessions and plain Global queries', () => {
    const allQuery = { include_archived: true, include_loop_runs: true, all_sessions: true };
    expect(sessionMatchesListQuery(integrationSession, allQuery, repos, { currentUserId: 1 })).toBe(
      false
    );
    expect(sessionMatchesListQuery(plainGlobalSession, allQuery, repos, { currentUserId: 1 })).toBe(
      true
    );

    const globalQuery = { include_archived: true, include_loop_runs: true, is_global: true };
    expect(
      sessionMatchesListQuery(integrationSession, globalQuery, repos, { currentUserId: 1 })
    ).toBe(true);
    expect(
      sessionMatchesListQuery(plainGlobalSession, globalQuery, repos, { currentUserId: 1 })
    ).toBe(true);
  });

  it('includes shared integration sessions in Shared with me and Global while keeping them out of owner All sessions', () => {
    const sharedIntegrationSession = {
      ...integrationSession,
      user_id: 1,
      is_shared: true,
    };
    const privateIntegrationSession = {
      ...integrationSession,
      user_id: 1,
      is_shared: false,
    };

    const sharedQuery = {
      include_archived: true,
      include_loop_runs: true,
      all_sessions: true,
      list_scope: 'shared',
    };
    expect(
      sessionMatchesListQuery(sharedIntegrationSession, sharedQuery, repos, { currentUserId: 2 })
    ).toBe(true);
    expect(
      sessionMatchesListQuery(sharedIntegrationSession, sharedQuery, repos, { currentUserId: 1 })
    ).toBe(false);
    expect(
      sessionMatchesListQuery(privateIntegrationSession, sharedQuery, repos, { currentUserId: 2 })
    ).toBe(false);

    const ownerAllQuery = { include_archived: true, include_loop_runs: true, all_sessions: true };
    expect(
      sessionMatchesListQuery(sharedIntegrationSession, ownerAllQuery, repos, { currentUserId: 1 })
    ).toBe(false);

    const ownerGlobalQuery = { include_archived: true, include_loop_runs: true, is_global: true };
    expect(
      sessionMatchesListQuery(sharedIntegrationSession, ownerGlobalQuery, repos, {
        currentUserId: 1,
      })
    ).toBe(true);
  });
});
