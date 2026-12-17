// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { createTestQueryClient, makeQueryClientWrapper } from '../../queries/testUtils.jsx';

const mocks = vi.hoisted(() => ({
  systemInfo: vi.fn(),
  storageBreakdown: vi.fn(),
  dockerStorage: vi.fn(),
  homeCaches: vi.fn(),
  pruneOrphanWorktrees: vi.fn(),
  pruneDockerSystem: vi.fn(),
  wipeHomeCache: vi.fn(),
  toastError: vi.fn(),
  authUser: { current: null },
}));

vi.mock('../../feathers.js', () => ({
  systemService: {
    systemInfo: (...args) => mocks.systemInfo(...args),
  },
  systemMaintenanceService: {
    storageBreakdown: (...args) => mocks.storageBreakdown(...args),
    dockerStorage: (...args) => mocks.dockerStorage(...args),
    homeCaches: (...args) => mocks.homeCaches(...args),
    pruneOrphanWorktrees: (...args) => mocks.pruneOrphanWorktrees(...args),
    pruneDockerSystem: (...args) => mocks.pruneDockerSystem(...args),
    wipeHomeCache: (...args) => mocks.wipeHomeCache(...args),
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

async function openDiskDetails() {
  fireEvent.click(await screen.findByRole('button', { name: 'Show details' }));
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
  global_sessions_bytes: 5,
  repos_bytes: 810,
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
};

const HOME_CACHES = {
  home: '/home/baguette',
  total_bytes: 120,
  caches: [
    { id: 'npm', label: 'npm', paths: ['.npm'], size_bytes: 40 },
    { id: 'mise', label: 'mise', paths: ['.local/share/mise/installs'], size_bytes: 80 },
  ],
};

const DOCKER = {
  available: true,
  containers: {
    size_bytes: 50,
    reclaimable_bytes: 10,
    total_count: 2,
    active_count: 1,
  },
  images: {
    size_bytes: 200,
    reclaimable_bytes: 80,
    total_count: 3,
    active_count: 1,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authUser.current = null;
  mocks.systemInfo.mockResolvedValue(SYSTEM_INFO);
  mocks.storageBreakdown.mockResolvedValue(STORAGE);
  mocks.dockerStorage.mockResolvedValue(DOCKER);
  mocks.homeCaches.mockResolvedValue(HOME_CACHES);
  mocks.wipeHomeCache.mockResolvedValue({ deleted_count: 1, freed_bytes: 40, deleted_paths: [] });
  mocks.pruneOrphanWorktrees.mockResolvedValue({
    deleted_count: 1,
    freed_bytes: 40,
    deleted_paths: ['/data/repos/acme/sessions/orphan'],
  });
  mocks.pruneDockerSystem.mockResolvedValue({ reclaimed_bytes: 90, stdout: '', stderr: '' });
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
    expect(mocks.dockerStorage).not.toHaveBeenCalled();
    expect(mocks.homeCaches).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull();
  });

  it('does not call admin maintenance endpoints for non-admins', async () => {
    mocks.authUser.current = { id: 2, admin: false };
    renderSystem();
    expect(await screen.findByText('baguette-host')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'CPU' })).toBeTruthy();
    expect(screen.getByText('0.10 / 2 cores')).toBeTruthy();
    expect(screen.getByText(/5 min 0.20 · 15 min 0.30 · 5% of capacity/)).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Disk' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull();
    expect(mocks.storageBreakdown).not.toHaveBeenCalled();
    expect(mocks.dockerStorage).not.toHaveBeenCalled();
    expect(mocks.homeCaches).not.toHaveBeenCalled();
  });

  it('shows Docker storage before the disk scan finishes', async () => {
    mocks.authUser.current = { id: 1, admin: true };
    let resolveBreakdown;
    mocks.storageBreakdown.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBreakdown = resolve;
        })
    );

    renderSystem();

    expect(await screen.findByRole('heading', { name: 'Disk' })).toBeTruthy();
    expect(mocks.storageBreakdown).not.toHaveBeenCalled();
    await openDiskDetails();
    expect(await screen.findByText('Scanning disk usage…')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'System prune' })).toBeTruthy();
    expect(await screen.findByText('2 containers · 10 B reclaimable')).toBeTruthy();
    expect(screen.queryByText('acme')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Event logs' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Retention policy' })).toBeNull();

    resolveBreakdown(STORAGE);
    expect(await screen.findByText('acme')).toBeTruthy();
  });

  it('shows the storage breakdown and runs cleanup and Docker prune for admins', async () => {
    mocks.authUser.current = { id: 1, admin: true };
    renderSystem();

    expect(await screen.findByRole('heading', { name: 'Disk' })).toBeTruthy();
    await openDiskDetails();
    expect(await screen.findByText('acme')).toBeTruthy();
    expect(screen.getByText('acme/orphan · 40 B')).toBeTruthy();
    expect(mocks.storageBreakdown).toHaveBeenCalledWith({ force_refresh: false });
    expect(mocks.dockerStorage).toHaveBeenCalledWith({ force_refresh: false });

    fireEvent.click(screen.getByRole('button', { name: 'Refresh storage' }));
    await waitFor(() => {
      expect(mocks.storageBreakdown).toHaveBeenCalledWith({ force_refresh: true });
      expect(mocks.dockerStorage).toHaveBeenCalledWith({ force_refresh: true });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Prune orphan worktrees' }));
    await waitFor(() => {
      expect(mocks.pruneOrphanWorktrees).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText('3 images · 80 B reclaimable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'System prune' }));
    await waitFor(() => {
      expect(mocks.pruneDockerSystem).toHaveBeenCalledTimes(1);
    });

    expect(await screen.findByRole('heading', { name: 'Home caches' })).toBeTruthy();
    expect(screen.getByText('.npm')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Wipe npm' }));
    await waitFor(() => {
      expect(mocks.wipeHomeCache).toHaveBeenCalledWith({ id: 'npm' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Wipe all caches' }));
    await waitFor(() => {
      expect(mocks.wipeHomeCache).toHaveBeenCalledWith({ id: 'all' });
    });
  });

  it('shows the Docker error verbatim when usage is unavailable', async () => {
    mocks.authUser.current = { id: 1, admin: true };
    mocks.dockerStorage.mockResolvedValue({
      available: false,
      error: 'docker system timed out after 120000ms',
    });
    renderSystem();
    await openDiskDetails();
    expect(
      await screen.findByText('Docker usage unavailable: docker system timed out after 120000ms')
    ).toBeTruthy();
    expect(screen.queryByText(/Docker is not available/)).toBeNull();
    expect(mocks.toastError).not.toHaveBeenCalledWith(
      'Failed to load Docker storage',
      expect.anything()
    );
  });

  it('toasts when an admin cleanup action fails', async () => {
    mocks.authUser.current = { id: 1, admin: true };
    mocks.pruneOrphanWorktrees.mockRejectedValueOnce(new Error('disk busy'));
    renderSystem();
    await openDiskDetails();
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
