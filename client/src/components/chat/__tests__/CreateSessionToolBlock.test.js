// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CreateSessionToolBlock from '../CreateSessionToolBlock.jsx';

const respondCreateSessionApproval = vi.fn();

vi.mock('../../../feathers.js', () => ({
  sessionsService: {
    respondCreateSessionApproval: (...args) => respondCreateSessionApproval(...args),
  },
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
}));

function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

const APPROVAL = {
  ok: true,
  approval_requested: true,
  request_id: 'req-card',
  is_global: false,
  repo_id: 3,
  repo_full_name: 'acme/repo',
  base_branch: 'main',
  create_new_branch: true,
  branch_name: 'feature/next',
  auto_push: true,
  initial_prompt: 'ship the widget',
  model: 'sonnet',
  model_params: JSON.stringify({ effort: 'high' }),
  agent_sdk: 'claude',
  agent_config_id: 9,
  preset_model_id: 2,
  plugins: ['review'],
  is_shared: false,
  notify_parent: true,
};

function renderCard(props) {
  return render(
    createElement(
      MemoryRouter,
      null,
      createElement(CreateSessionToolBlock, { sessionId: 7, args: {}, ...props })
    )
  );
}

describe('CreateSessionToolBlock', () => {
  beforeEach(() => {
    cleanup();
    respondCreateSessionApproval.mockReset();
    respondCreateSessionApproval.mockResolvedValue({
      ok: true,
      approval_outcome: 'created',
      session_id: 55,
      session_path: '/sessions/55',
    });
  });

  it('shows the resolved model and every other request field', () => {
    renderCard({ result: toolResult(APPROVAL) });
    expect(screen.getByText('sonnet')).toBeTruthy();
    expect(screen.getByText('claude')).toBeTruthy();
    expect(screen.getByText('9')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText(/acme\/repo/)).toBeTruthy();
    expect(screen.getByText('main')).toBeTruthy();
    expect(screen.getByText('feature/next')).toBeTruthy();
    expect(screen.getByText('ship the widget')).toBeTruthy();
    expect(screen.getByText('review')).toBeTruthy();
    expect(screen.getByText(/effort/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy();
  });

  it('approves with the stored request id', () => {
    renderCard({ result: toolResult(APPROVAL) });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(respondCreateSessionApproval).toHaveBeenCalledWith({
      id: 7,
      request_id: 'req-card',
      decision: 'approve',
    });
  });

  it('shows a global session without a repository', () => {
    renderCard({
      result: toolResult({
        ...APPROVAL,
        is_global: true,
        repo_id: null,
        repo_full_name: null,
        base_branch: null,
        create_new_branch: null,
        branch_name: null,
        auto_push: null,
      }),
    });
    expect(screen.getByText('Global session')).toBeTruthy();
    expect(screen.queryByText('acme/repo')).toBeNull();
    expect(screen.getByText('sonnet')).toBeTruthy();
  });
});
