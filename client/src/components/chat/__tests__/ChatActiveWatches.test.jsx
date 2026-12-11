// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createTestQueryClient, makeQueryClientWrapper } from '../../../queries/testUtils.jsx';
import ChatActiveWatches from '../ChatActiveWatches.tsx';

const mockUseActiveWatchedAgents = vi.fn();

vi.mock('../../../hooks/useActiveWatchedAgents.js', () => ({
  useActiveWatchedAgents: (...args) => mockUseActiveWatchedAgents(...args),
}));

vi.mock('../../../hooks/useFilterRoutes.js', () => ({
  useFilterRoutes: () => ({ sessionUrl: (id) => `/session/${id}` }),
}));

describe('ChatActiveWatches', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders a waiting clock icon when a watched subagent is waiting for usage-limit reset', () => {
    mockUseActiveWatchedAgents.mockReturnValue({
      loading: false,
      watches: [
        {
          agent_id: 12,
          ref: 2,
          name: 'Helper',
          agent_type: 'subagent',
          status: 'stopped',
          usage_limit_resume_at: '2026-12-07T17:00:00.000Z',
          session_id: 5,
          session_label: 'Main',
          is_global: false,
          repo_id: 1,
        },
        {
          agent_id: 13,
          ref: 3,
          name: 'Runner',
          agent_type: 'subagent',
          status: 'running',
          usage_limit_resume_at: null,
          session_id: 5,
          session_label: 'Main',
          is_global: false,
          repo_id: 1,
        },
      ],
    });

    const QueryWrapper = makeQueryClientWrapper(createTestQueryClient());
    render(
      <QueryWrapper>
        <MemoryRouter>
          <ChatActiveWatches observerAgentId={1} currentSessionId={5} />
        </MemoryRouter>
      </QueryWrapper>
    );

    expect(screen.getByLabelText('Waiting for reset')).toBeTruthy();
    const helperLink = screen.getByRole('link', { name: /Helper/i });
    expect(helperLink.getAttribute('title')).toBe('Waiting for usage limit reset');
    expect(helperLink.textContent).toContain('waiting');

    const runnerLink = screen.getByRole('link', { name: /Runner/i });
    expect(runnerLink.getAttribute('title')).toBeNull();
    expect(runnerLink.textContent).toContain('running');
  });
});
