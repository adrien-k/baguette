// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Pin } from 'lucide-react';
import SessionCardLayout from '../SessionCardLayout.jsx';
import StopSession from '../StopSession.jsx';
import TaskLogModal from '../TaskLogModal.jsx';

vi.mock('../../hooks/useGetTaskLogs.js', () => ({
  useGetTaskLogs: () => ({ logs: '', loading: false }),
}));

vi.mock('../../hooks/useFilterRoutes.js', () => ({
  useFilterRoutes: () => ({ sessionUrl: () => '/session/1' }),
}));

afterEach(cleanup);

describe('icon-only buttons', () => {
  it('names session card actions', () => {
    render(
      <SessionCardLayout
        title="Alpha"
        actions={[{ icon: Pin, onClick: vi.fn(), title: 'Pin session' }]}
      />
    );

    expect(screen.getByRole('button', { name: 'Pin session' }).getAttribute('type')).toBe('button');
  });

  it('names the stop control', () => {
    render(<StopSession session={{ id: 1, status: 'running' }} />);

    expect(screen.getByRole('button', { name: 'Stop' }).getAttribute('type')).toBe('button');
  });

  it('names task log actions', () => {
    render(
      <TaskLogModal
        task={{ id: 4, status: 'exited', exitCode: 1, label: 'test', command: 'pnpm test' }}
        onClose={vi.fn()}
        onRetry={vi.fn()}
        onKill={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Retry' }).getAttribute('type')).toBe('button');
    expect(screen.getByRole('button', { name: 'Close' }).getAttribute('type')).toBe('button');
  });
});
