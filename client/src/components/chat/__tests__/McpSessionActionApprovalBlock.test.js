// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import McpSessionActionApprovalBlock from '../McpSessionActionApprovalBlock.tsx';
import { sessionsService } from '../../../feathers.js';
import { toastError } from '../../../utils/toastError.jsx';

vi.mock('../../../feathers.js', () => ({
  sessionsService: {
    resolveMcpActionApproval: vi.fn(),
  },
}));

vi.mock('../../../utils/toastError.jsx', () => ({
  toastError: vi.fn(),
}));

function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

const REQUEST_ID = '11111111-2222-4333-8444-555555555555';

function renderBlock(props) {
  return render(
    createElement(
      MemoryRouter,
      null,
      createElement(McpSessionActionApprovalBlock, {
        isError: false,
        sessionId: 42,
        ...props,
      })
    )
  );
}

describe('McpSessionActionApprovalBlock', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders Accept and Deny buttons for pending CreateSession and calls resolveMcpActionApproval on Accept', async () => {
    sessionsService.resolveMcpActionApproval.mockResolvedValueOnce({
      ok: true,
      patched: true,
      outcome: 'approved',
      message_id: 101,
      result: {
        sessionId: 77,
        sessionPath: '/sessions/77',
        message: 'Session created: /sessions/77',
      },
      error: null,
    });

    renderBlock({
      toolName: 'CreateSession',
      args: { repo_id: 1, base_branch: 'main', initial_prompt: 'Implement dark mode' },
      result: toolResult({
        ok: true,
        approval_requested: true,
        request_id: REQUEST_ID,
        summary: 'Create a new session on acme/app (main)',
        pending_action: {
          tool: 'CreateSession',
          repo_full_name: 'acme/app',
          base_branch: 'main',
          is_global: false,
          initial_prompt: 'Implement dark mode',
        },
      }),
    });

    expect(screen.getByText('CreateSession')).toBeTruthy();
    expect(screen.getByText('approval requested')).toBeTruthy();
    expect(screen.getByText('acme/app (main)')).toBeTruthy();
    expect(screen.getByText('Implement dark mode')).toBeTruthy();

    const acceptBtn = screen.getByRole('button', { name: 'Accept' });
    const denyBtn = screen.getByRole('button', { name: 'Deny' });
    expect(acceptBtn).toBeTruthy();
    expect(denyBtn).toBeTruthy();

    fireEvent.click(acceptBtn);

    await waitFor(() => {
      expect(sessionsService.resolveMcpActionApproval).toHaveBeenCalledWith({
        id: 42,
        request_id: REQUEST_ID,
        decision: 'accept',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('approved')).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    const link = screen.getByRole('link', { name: 'Open session #77' });
    expect(link.getAttribute('href')).toBe('/sessions/77');
  });

  it('calls resolveMcpActionApproval with deny for CreateSessionMessage and hides buttons once resolved', async () => {
    sessionsService.resolveMcpActionApproval.mockResolvedValueOnce({
      ok: true,
      patched: true,
      outcome: 'denied',
      message_id: 102,
      result: null,
      error: null,
    });

    renderBlock({
      toolName: 'CreateSessionMessage',
      args: { session_id: 9, text: 'Please check CI' },
      result: toolResult({
        ok: true,
        approval_requested: true,
        request_id: REQUEST_ID,
        target_session_id: 9,
        target_session_label: 'CI fix',
        pending_action: {
          tool: 'CreateSessionMessage',
          session_id: 9,
          text: 'Please check CI',
        },
      }),
    });

    expect(screen.getByText('CreateSessionMessage')).toBeTruthy();
    expect(screen.getByText('Session #9')).toBeTruthy();
    expect(screen.getByText('Please check CI')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));

    await waitFor(() => {
      expect(sessionsService.resolveMcpActionApproval).toHaveBeenCalledWith({
        id: 42,
        request_id: REQUEST_ID,
        decision: 'deny',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('denied')).toBeTruthy();
    });
    expect(screen.getByText('Denied by user')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('hides buttons on remount when approval_outcome is already persisted', () => {
    renderBlock({
      toolName: 'CreateSession',
      args: {},
      result: toolResult({
        ok: true,
        approval_requested: false,
        approval_outcome: 'approved',
        request_id: REQUEST_ID,
        executed_result: { sessionId: 88, sessionPath: '/sessions/88' },
      }),
    });

    expect(screen.getByText('approved')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open session #88' })).toBeTruthy();
  });

  it('surfaces errors via toastError and keeps buttons enabled when resolution fails', async () => {
    const err = new Error('Network failed');
    sessionsService.resolveMcpActionApproval.mockRejectedValueOnce(err);

    renderBlock({
      toolName: 'CreateSessionMessage',
      args: { session_id: 9, text: 'Ping' },
      result: toolResult({
        ok: true,
        approval_requested: true,
        request_id: REQUEST_ID,
        target_session_id: 9,
        pending_action: { tool: 'CreateSessionMessage', session_id: 9, text: 'Ping' },
      }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('Failed to approve CreateSessionMessage', err);
    });
    expect(screen.getByRole('button', { name: 'Accept' }).hasAttribute('disabled')).toBe(false);
  });
});
