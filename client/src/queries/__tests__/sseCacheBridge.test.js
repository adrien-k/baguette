// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const makeService = () => {
    const listeners = [];
    const api = {
      on: (event, listener) => listeners.push({ event, listener }),
      off: (event, listener) => {
        const index = listeners.findIndex((l) => l.event === event && l.listener === listener);
        if (index !== -1) listeners.splice(index, 1);
      },
      emit: (event, payload) => {
        for (const l of [...listeners]) {
          if (l.event === event) l.listener(payload);
        }
      },
      listeners,
    };
    return api;
  };
  return {
    sessionsService: makeService(),
    agentsService: makeService(),
    agentObserversService: makeService(),
    messagesService: makeService(),
    reposService: makeService(),
    tasksService: makeService(),
    sessionIssuesService: makeService(),
    usersService: makeService(),
    loopsService: makeService(),
    sessionPlansService: makeService(),
    sessionTodosService: makeService(),
    sessionImagesService: makeService(),
    sessionFilesService: makeService(),
    agentModelPresetsService: makeService(),
    usageModelPricingService: makeService(),
    integrationsService: makeService(),
    userIntegrationSettingsService: makeService(),
    userTelegramSettingsService: makeService(),
    mcpClientsService: makeService(),
    agentConfigsService: makeService(),
    queuedMessagesService: makeService(),
  };
});

vi.mock('../../feathers.js', () => ({
  sessionsService: mocks.sessionsService,
  agentsService: mocks.agentsService,
  agentObserversService: mocks.agentObserversService,
  messagesService: mocks.messagesService,
  reposService: mocks.reposService,
  tasksService: mocks.tasksService,
  sessionIssuesService: mocks.sessionIssuesService,
  usersService: mocks.usersService,
  loopsService: mocks.loopsService,
  sessionPlansService: mocks.sessionPlansService,
  sessionTodosService: mocks.sessionTodosService,
  sessionImagesService: mocks.sessionImagesService,
  sessionFilesService: mocks.sessionFilesService,
  agentModelPresetsService: mocks.agentModelPresetsService,
  usageModelPricingService: mocks.usageModelPricingService,
  integrationsService: mocks.integrationsService,
  userIntegrationSettingsService: mocks.userIntegrationSettingsService,
  userTelegramSettingsService: mocks.userTelegramSettingsService,
  mcpClientsService: mocks.mcpClientsService,
  agentConfigsService: mocks.agentConfigsService,
  queuedMessagesService: mocks.queuedMessagesService,
}));

import { QueryClient } from '@tanstack/react-query';
import { startSseCacheBridge } from '../sseCacheBridge.js';
import { resyncActiveQueriesFromServer, resetReconnectResyncForTests } from '../reconnectResync.js';
import { setRealtimeScope } from '../realtimeScope.js';
import {
  sessionKeys,
  sessionIssueKeys,
  loopKeys,
  agentModelPresetKeys,
  agentWatchKeys,
  integrationKeys,
  userIntegrationSettingsKeys,
  userTelegramSettingsKeys,
  mcpClientKeys,
  agentKeys,
  agentConfigKeys,
  queuedMessageKeys,
  repoKeys,
} from '../keys.js';

let queryClient;
let stopBridge;

beforeEach(() => {
  queryClient = new QueryClient();
  stopBridge = startSseCacheBridge(queryClient);
});

afterEach(() => {
  stopBridge();
  resetReconnectResyncForTests();
  setRealtimeScope({ repos: [], currentUserId: null });
  queryClient.clear();
});

const listQuery = { include_archived: true };
const scope = {
  repos: [{ id: 1, full_name: 'acme/a', show_in_all_sessions: true }],
  currentUserId: 7,
};
const owned = {
  id: 10,
  user_id: 7,
  repo_id: 1,
  repo_full_name: 'acme/a',
  status: 'running',
};

function seedList(rows) {
  queryClient.setQueryData(sessionKeys.list(listQuery), {
    pages: [{ data: rows, total: rows.length }],
    pageParams: [0],
  });
}

function seedDetail(session) {
  queryClient.setQueryData(sessionKeys.detail(session.id), session);
}

function readList() {
  return queryClient.getQueryData(sessionKeys.list(listQuery));
}

describe('sseCacheBridge', () => {
  it('merges session patches into lists and details', () => {
    setRealtimeScope(scope);
    seedList([owned]);
    seedDetail(owned);

    mocks.sessionsService.emit('patched', { id: 10, status: 'completed' });

    expect(readList().pages[0].data[0]).toMatchObject({ id: 10, status: 'completed' });
    expect(queryClient.getQueryData(sessionKeys.detail(10))).toMatchObject({
      id: 10,
      status: 'completed',
    });
  });

  it('respects the list query filter when inserting', () => {
    setRealtimeScope(scope);
    const repoListKey = sessionKeys.list({ repo_id: 1 });
    queryClient.setQueryData(repoListKey, {
      pages: [{ data: [owned], total: 1 }],
      pageParams: [0],
    });

    mocks.sessionsService.emit('created', { ...owned, id: 11, repo_id: 2 });
    expect(queryClient.getQueryData(repoListKey).pages[0].data).toHaveLength(1);

    mocks.sessionsService.emit('created', { ...owned, id: 12, repo_id: 1 });
    expect(queryClient.getQueryData(repoListKey).pages[0].data).toHaveLength(2);
  });

  it('drops detail and counts queries when a session is removed', () => {
    setRealtimeScope(scope);
    seedList([owned]);
    seedDetail(owned);
    queryClient.setQueryData(sessionKeys.counts(10), { open_issues_count: 1 });

    mocks.sessionsService.emit('removed', owned);

    expect(readList().pages[0].data).toEqual([]);
    expect(queryClient.getQueryData(sessionKeys.detail(10))).toBeUndefined();
    expect(queryClient.getQueryData(sessionKeys.counts(10))).toBeUndefined();
  });

  it('applies agent patches to lists and details', () => {
    setRealtimeScope(scope);
    seedList([{ ...owned, agents: [{ id: 5, ref: 1, status: 'idle' }] }]);
    seedDetail({ ...owned, agents: [{ id: 5, ref: 1, status: 'idle' }] });

    mocks.agentsService.emit('patched', {
      session_id: 10,
      id: 5,
      ref: 1,
      status: 'running',
    });

    expect(readList().pages[0].data[0].agents[0].status).toBe('running');
    expect(queryClient.getQueryData(sessionKeys.detail(10)).agents[0].status).toBe('running');
  });

  it('inserts messages into matching message entries only', () => {
    const allAgentsKey = ['messages', '10', null];
    const agentScopedKey = ['messages', '10', '2'];
    queryClient.setQueryData(allAgentsKey, {
      pages: [[{ id: 1, session_id: 10, agent_id: 2 }]],
      pageParams: [null],
    });
    queryClient.setQueryData(agentScopedKey, {
      pages: [[{ id: 1, session_id: 10, agent_id: 2 }]],
      pageParams: [null],
    });

    mocks.messagesService.emit('created', { id: 2, session_id: 10, agent_id: 2 });

    expect(queryClient.getQueryData(allAgentsKey).pages[0]).toHaveLength(2);
    expect(queryClient.getQueryData(agentScopedKey).pages[0]).toHaveLength(2);
  });

  it('does not insert other agents messages into agent-scoped entries', () => {
    const agentScopedKey = ['messages', '10', '2'];
    queryClient.setQueryData(agentScopedKey, {
      pages: [[{ id: 1, session_id: 10, agent_id: 2 }]],
      pageParams: [null],
    });

    mocks.messagesService.emit('created', { id: 2, session_id: 10, agent_id: 3 });

    expect(queryClient.getQueryData(agentScopedKey).pages[0]).toHaveLength(1);
  });

  it('holds message events until an in-flight reconnect reload finishes', async () => {
    const allAgentsKey = ['messages', '10', null];
    queryClient.setQueryData(allAgentsKey, {
      pages: [[{ id: 1, session_id: 10, agent_id: 2 }]],
      pageParams: [null],
    });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    queryClient.invalidateQueries = () => gate;

    const pending = resyncActiveQueriesFromServer(queryClient);
    mocks.messagesService.emit('created', { id: 2, session_id: 10, agent_id: 2 });
    expect(queryClient.getQueryData(allAgentsKey).pages[0]).toHaveLength(1);

    release();
    await pending;
    expect(queryClient.getQueryData(allAgentsKey).pages[0]).toHaveLength(2);
  });

  it('invalidates session counts when tasks or issues change', () => {
    queryClient.setQueryData(sessionKeys.counts(10), { open_issues_count: 0 });
    expect(queryClient.getQueryState(sessionKeys.counts(10)).isInvalidated).toBe(false);

    mocks.tasksService.emit('created', { id: 1, session_id: 10 });
    expect(queryClient.getQueryState(sessionKeys.counts(10)).isInvalidated).toBe(true);

    mocks.sessionIssuesService.emit('patched', { id: 2, session_id: 10 });
    expect(queryClient.getQueryState(sessionKeys.counts(10)).isInvalidated).toBe(true);

    // Rows without a session must not invalidate anything.
    queryClient.refetchQueries({ queryKey: sessionKeys.counts(10) });
    mocks.sessionIssuesService.emit('created', { id: 3, session_id: null });
    mocks.tasksService.emit('patched', { id: 4 });
  });

  it('merges issue events into matching session entries only', () => {
    const issueKey = sessionIssueKeys.session(10);
    queryClient.setQueryData(issueKey, [
      { id: 1, session_id: 10, severity: 'high', status: 'opened' },
    ]);

    mocks.sessionIssuesService.emit('created', {
      id: 2,
      session_id: 10,
      severity: 'low',
      status: 'opened',
    });
    expect(queryClient.getQueryData(issueKey)).toHaveLength(2);

    // Closed patches drop the row.
    mocks.sessionIssuesService.emit('patched', { id: 2, session_id: 10, status: 'closed' });
    expect(queryClient.getQueryData(issueKey)).toHaveLength(1);

    // Other sessions' issues do not land here.
    mocks.sessionIssuesService.emit('created', {
      id: 3,
      session_id: 11,
      severity: 'low',
      status: 'opened',
    });
    expect(queryClient.getQueryData(issueKey)).toHaveLength(1);

    mocks.sessionIssuesService.emit('removed', { id: 1, session_id: 10 });
    expect(queryClient.getQueryData(issueKey)).toEqual([]);
  });

  it('invalidates active watches when an agent status changes or a watch row changes', () => {
    queryClient.setQueryData(agentWatchKeys.observer(4), []);
    expect(queryClient.getQueryState(agentWatchKeys.observer(4)).isInvalidated).toBe(false);

    mocks.agentsService.emit('patched', { id: 9, session_id: 10, status: 'running' });
    expect(queryClient.getQueryState(agentWatchKeys.observer(4)).isInvalidated).toBe(true);

    queryClient.setQueryData(agentWatchKeys.observer(4), []);
    mocks.agentsService.emit('patched', { id: 9, session_id: 10, name: 'Renamed' });
    expect(queryClient.getQueryState(agentWatchKeys.observer(4)).isInvalidated).toBe(false);

    mocks.agentObserversService.emit('created', { observer_agent_id: 4, agent_id: 9 });
    expect(queryClient.getQueryState(agentWatchKeys.observer(4)).isInvalidated).toBe(true);

    queryClient.setQueryData(agentWatchKeys.observer(4), []);
    mocks.sessionsService.emit('patched', {
      id: 10,
      usage_limit_resume_at: '2026-12-07T17:00:00.000Z',
    });
    expect(queryClient.getQueryState(agentWatchKeys.observer(4)).isInvalidated).toBe(true);
  });

  it('invalidates loops entries on any loop change', () => {
    queryClient.setQueryData(loopKeys.all, [{ id: 1 }]);
    expect(queryClient.getQueryState(loopKeys.all).isInvalidated).toBe(false);

    mocks.loopsService.emit('created', { id: 1 });
    expect(queryClient.getQueryState(loopKeys.all).isInvalidated).toBe(true);
  });

  it('upserts and removes preset rows in the cached list', () => {
    const preset = { id: 5, description: 'A', enabled: true };
    queryClient.setQueryData(agentModelPresetKeys.list(), [preset]);

    mocks.agentModelPresetsService.emit('patched', {
      ...preset,
      description: 'A2',
      enabled: false,
    });
    expect(queryClient.getQueryData(agentModelPresetKeys.list())).toEqual([
      { id: 5, description: 'A2', enabled: false },
    ]);

    mocks.agentModelPresetsService.emit('created', { id: 6, description: 'B', enabled: true });
    expect(queryClient.getQueryData(agentModelPresetKeys.list()).map((row) => row.id)).toEqual([
      5, 6,
    ]);

    mocks.agentModelPresetsService.emit('removed', { id: 5 });
    expect(queryClient.getQueryData(agentModelPresetKeys.list()).map((row) => row.id)).toEqual([6]);
  });

  it('invalidates integrations entries on created, patched, and removed events', () => {
    for (const event of ['created', 'patched', 'removed']) {
      queryClient.setQueryData(integrationKeys.list(), [{ id: 1, name: 'Telegram Adrien' }]);
      expect(queryClient.getQueryState(integrationKeys.list()).isInvalidated).toBe(false);

      mocks.integrationsService.emit(event, { id: 1 });
      expect(queryClient.getQueryState(integrationKeys.list()).isInvalidated).toBe(true);
    }
  });

  it('invalidates user-telegram-settings entries on created and patched events', () => {
    for (const event of ['created', 'patched']) {
      queryClient.setQueryData(userTelegramSettingsKeys.me(), { telegram_username: 'adrien' });
      expect(queryClient.getQueryState(userTelegramSettingsKeys.me()).isInvalidated).toBe(false);

      mocks.userTelegramSettingsService.emit(event, { user_id: 1 });
      expect(queryClient.getQueryState(userTelegramSettingsKeys.me()).isInvalidated).toBe(true);
    }
  });

  it('merges agent-list patches and refetches when a created row is missing', () => {
    const key = agentKeys.list(10);
    queryClient.setQueryData(key, [{ id: 5, session_id: 10, status: 'idle', name: 'Builder' }]);

    mocks.agentsService.emit('patched', { id: 5, session_id: 10, status: 'running' });
    expect(queryClient.getQueryData(key)[0].status).toBe('running');

    queryClient.setQueryData(key, [{ id: 5, session_id: 10, status: 'running' }]);
    mocks.agentsService.emit('created', { id: 6, session_id: 10, status: 'idle' });
    expect(queryClient.getQueryState(key).isInvalidated).toBe(true);

    mocks.agentsService.emit('removed', { id: 5, session_id: 10 });
    expect(queryClient.getQueryData(key).map((row) => row.id)).toEqual([]);
  });

  it('invalidates agent configurations on created, patched, updated, and removed', () => {
    for (const event of ['created', 'patched', 'updated', 'removed']) {
      queryClient.setQueryData(agentConfigKeys.list(), [{ id: 1, label: 'Claude' }]);
      expect(queryClient.getQueryState(agentConfigKeys.list()).isInvalidated).toBe(false);
      mocks.agentConfigsService.emit(event, { id: 1 });
      expect(queryClient.getQueryState(agentConfigKeys.list()).isInvalidated).toBe(true);
    }
  });

  it('merges queued messages for the matching session', () => {
    const key = queuedMessageKeys.session(10);
    queryClient.setQueryData(key, [{ id: 1, session_id: 10, message_json: 'a' }]);

    mocks.queuedMessagesService.emit('created', { id: 2, session_id: 10, message_json: 'b' });
    expect(queryClient.getQueryData(key).map((row) => row.id)).toEqual([1, 2]);

    mocks.queuedMessagesService.emit('patched', { id: 2, session_id: 10, message_json: 'c' });
    expect(queryClient.getQueryData(key)[1].message_json).toBe('c');

    mocks.queuedMessagesService.emit('created', { id: 9, session_id: 11, message_json: 'other' });
    expect(queryClient.getQueryData(key)).toHaveLength(2);

    mocks.queuedMessagesService.emit('removed', { id: 1, session_id: 10 });
    expect(queryClient.getQueryData(key).map((row) => row.id)).toEqual([2]);
  });

  it('invalidates the registered-repo list and closed-issue count', () => {
    queryClient.setQueryData(repoKeys.allRegistered(), [{ id: 1 }]);
    mocks.reposService.emit('created', { id: 2 });
    expect(queryClient.getQueryState(repoKeys.allRegistered()).isInvalidated).toBe(true);

    queryClient.setQueryData(sessionIssueKeys.closedCount(10), 1);
    queryClient.setQueryData(sessionIssueKeys.closed(10), []);
    mocks.sessionIssuesService.emit('patched', { id: 4, session_id: 10, status: 'closed' });
    expect(queryClient.getQueryState(sessionIssueKeys.closedCount(10)).isInvalidated).toBe(true);
    expect(queryClient.getQueryData(sessionIssueKeys.closed(10))).toEqual([
      { id: 4, session_id: 10, status: 'closed' },
    ]);
    expect(queryClient.getQueryData(sessionIssueKeys.closedCount(10))).toBe(1);
  });

  it('invalidates user-integration-settings entries on created and patched events', () => {
    for (const event of ['created', 'patched']) {
      queryClient.setQueryData(userIntegrationSettingsKeys.list(), []);
      expect(queryClient.getQueryState(userIntegrationSettingsKeys.list()).isInvalidated).toBe(
        false
      );

      mocks.userIntegrationSettingsService.emit(event, { user_id: 1, integration_id: 3 });
      expect(queryClient.getQueryState(userIntegrationSettingsKeys.list()).isInvalidated).toBe(
        true
      );
    }
  });

  it('invalidates mcp-clients entries on created, patched, and removed events', () => {
    for (const event of ['created', 'patched', 'removed']) {
      queryClient.setQueryData(mcpClientKeys.list(), []);
      expect(queryClient.getQueryState(mcpClientKeys.list()).isInvalidated).toBe(false);

      mocks.mcpClientsService.emit(event, { id: 1 });
      expect(queryClient.getQueryState(mcpClientKeys.list()).isInvalidated).toBe(true);
    }
  });
});
