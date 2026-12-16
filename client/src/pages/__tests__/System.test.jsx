// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  systemInfo: vi.fn(),
  storageBreakdown: vi.fn(),
  retentionSettings: vi.fn(),
  pruneOrphanWorktrees: vi.fn(),
  pruneEventLogs: vi.fn(),
  updateRetentionSettings: vi.fn(),
  toastError: vi.fn(),
  authUser: { current: null },
}));

vi.mock('../../feathers.js', () => ({
  systemService: {
    systemInfo: (...args) => mocks.systemInfo(...args),
  },
  systemMaintenanceService: {
    storageBreakdown: (...args) => mocks.storageBreakdown(...args),
    retentionSettings: (...args) => mocks.retentionSettings(...args),
    pruneOrphanWorktrees: (...args) => mocks.pruneOrphanWorktrees(...args),
    pruneEventLogs: (...args) => mocks.pruneEventLogs(...args),
    updateRetentionSettings: (...args) => mocks.updateRetentionSettings(...args),
  },
}));

vi.mock('../../hooks/useAuth.jsx', () => ({
  useAuth: () => ({ user: mocks.authUser.current }),
}));

vi.mock('../../utils/toastError.jsx', () => ({
  toastError: mocks.toastError,
  toastFeathersError: mocks.toastError,
}));

import System from '../System.jsx';

const SYSTEM_INFO = {
  hostname: 'baguette-host',
  platform: 'linux',
  arch: 'x64',
  uptime_seconds: 120,
  cpu: { count: 2, model: 'Test CPU', speed_mhz: 2400 },
  load_avg: [0.1, 0.2, 0.3],
  memory: { total_bytes: 1000, free_bytes: 400, used_bytes: 600 },
  disk: { path: '/data', total_bytes: 2000, available_bytes: 500 },
  git_sha: 'abcdef1234567890',
  container_uptime_seconds: 50,
};

function renderSystem() {
  const queryClient = createTestQueryClient();
  const QueryWrapper = makeQueryClientWrapper(queryClient);
  return render(<System />, { wrapper: QueryWrapper });
}

afterEach(() => {
  cleanup();
});

const STORAGE = {
  cached: false,
  computed_at: '2026-12-15T00:00:00.000Z',
  total_bytes: 1000,
  database_bytes: 100,
  images_bytes: 50,
  session_files_bytes: 25,
  agent_events_bytes: 10,
  repos_bytes: 815,
  repos: [{ name: 'acme', total_bytes: 815, session_count: 2, orphan_count: 1 }],
  orphans: [
    {
      path: '/data/repos/acme/sessions/orphan',
      repo_name: 'acme',
      session_dir: 'orphan',
      size_bytes: 40,
      mtime_iso: '2026-01-01T00:00:00.000Z',
    },
  ],
  retention: { auto_archive_merged_days: 14, event_log_retention_days: 30 },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authUser.current = null;
  mocks.systemInfo.mockResolvedValue(SYSTEM_INFO);
  mocks.storageBreakdown.mockResolvedValue(STORAGE);
  mocks.retentionSettings.mockResolvedValue(STORAGE.retention);
  mocks.pruneOrphanWorktrees.mockResolvedValue({
    deleted_count: 1,
    freed_bytes: 40,
    deleted_paths: ['/data/repos/acme/sessions/orphan'],
  });
  mocks.pruneEventLogs.mockResolvedValue({ deleted_count: 2, freed_bytes: 8 });
  mocks.updateRetentionSettings.mockResolvedValue({
    auto_archive_merged_days: 21,
    event_log_retention_days: 30,
  });
});

describe('System', () => {
  it('exits Loading… after a fetch failure and retries', async () => {
    mocks.systemInfo.mockRejectedValueOnce(new Error('system down'));
    mocks.systemInfo.mockResolvedValueOnce(SYSTEM_INFO);

    renderSystem();

    const retryButtons = await screen.findAllByRole('button', { name: 'Retry' }, { timeout: 4000 });
    expect(retryButtons.length).toBeGreaterThan(0);
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getAllByText('Failed to load system information.').length).toBeGreaterThan(0);
    expect(mocks.toastError).toHaveBeenCalledWith(
      'Failed to load system information',
      expect.any(Error)
    );

    fireEvent.click(retryButtons[0]);

    expect(await screen.findByText('baguette-host')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(mocks.systemInfo).toHaveBeenCalledTimes(2);
    expect(mocks.storageBreakdown).not.toHaveBeenCalled();
    expect(mocks.retentionSettings).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Storage & Hygiene' })).toBeNull();
  });

  it('does not call admin maintenance endpoints for non-admins', async () => {
    mocks.authUser.current = { id: 2, admin: false };
    renderSystem();
    expect(await screen.findByText('baguette-host')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Storage & Hygiene' })).toBeNull();
    expect(mocks.storageBreakdown).not.toHaveBeenCalled();
    expect(mocks.retentionSettings).not.toHaveBeenCalled();
  });

  it('shows event log and retention controls before the disk scan finishes', async () => {
    mocks.authUser.current = { id: 1, admin: true };
    let resolveBreakdown;
    mocks.storageBreakdown.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBreakdown = resolve;
        })
    );

    renderSystem();

    expect(await screen.findByRole('heading', { name: 'Storage & Hygiene' })).toBeTruthy();
    expect(await screen.findByText('Scanning disk usage…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Prune old event logs' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save retention settings' })).toBeTruthy();
    expect(screen.queryByText('acme')).toBeNull();

    resolveBreakdown(STORAGE);
    expect(await screen.findByText('acme')).toBeTruthy();
  });

  it('shows the storage breakdown and runs cleanup and retention actions for admins', async () => {
    mocks.authUser.current = { id: 1, admin: true };
    renderSystem();

    expect(await screen.findByRole('heading', { name: 'Storage & Hygiene' })).toBeTruthy();
    expect(await screen.findByText('acme')).toBeTruthy();
    expect(screen.getByText('acme/orphan · 40 B')).toBeTruthy();
    expect(mocks.storageBreakdown).toHaveBeenCalledWith({ force_refresh: false });

    fireEvent.click(screen.getByRole('button', { name: 'Refresh storage' }));
    await waitFor(() => {
      expect(mocks.storageBreakdown).toHaveBeenCalledWith({ force_refresh: true });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Prune orphan worktrees' }));
    await waitFor(() => {
      expect(mocks.pruneOrphanWorktrees).toHaveBeenCalledTimes(1);
    });

    fireEvent.change(screen.getByLabelText('Delete event logs older than (days)'), {
      target: { value: '45' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Prune old event logs' }));
    await waitFor(() => {
      expect(mocks.pruneEventLogs).toHaveBeenCalledWith({ older_than_days: 45 });
    });

    await waitFor(() => {
      expect(screen.getByLabelText('Event log retention (days)').value).toBe('30');
    });
    fireEvent.change(screen.getByLabelText('Auto-archive merged sessions (days)'), {
      target: { value: '21' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save retention settings' }));
    await waitFor(() => {
      expect(mocks.updateRetentionSettings).toHaveBeenCalledWith({
        event_log_retention_days: 30,
        auto_archive_merged_days: 21,
      });
    });
  });

  it('toasts when an admin cleanup action fails', async () => {
    mocks.authUser.current = { id: 1, admin: true };
    mocks.pruneOrphanWorktrees.mockRejectedValueOnce(new Error('disk busy'));
    renderSystem();
    await screen.findByText('acme');
    fireEvent.click(screen.getByRole('button', { name: 'Prune orphan worktrees' }));
    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(
        'Failed to prune orphan worktrees',
        expect.any(Error)
      );
    });
  });
});
