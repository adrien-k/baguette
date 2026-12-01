// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import RequestMcpServerToolBlock from '../RequestMcpServerToolBlock.jsx';

const respondRequestMcpServerApproval = vi.fn();

vi.mock('../../../feathers.js', () => ({
  sessionsService: {
    respondRequestMcpServerApproval: (...args) => respondRequestMcpServerApproval(...args),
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
  request_id: 'req-mcp',
  server_id: 4,
  name: 'docs',
  transport: 'http',
  url: 'https://mcp.example/mcp',
  description: 'Project docs',
  reason: 'Need search',
};

describe('RequestMcpServerToolBlock', () => {
  beforeEach(() => {
    cleanup();
    respondRequestMcpServerApproval.mockReset();
    respondRequestMcpServerApproval.mockResolvedValue({
      ok: true,
      approval_outcome: 'approved',
      server_id: 4,
      name: 'docs',
    });
  });

  it('shows the server and approves through the session method', () => {
    render(
      createElement(RequestMcpServerToolBlock, {
        sessionId: 7,
        args: {},
        result: toolResult(APPROVAL),
      })
    );
    expect(screen.getByText('docs')).toBeTruthy();
    expect(screen.getByText('https://mcp.example/mcp')).toBeTruthy();
    expect(screen.getByText('Need search')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(respondRequestMcpServerApproval).toHaveBeenCalledWith({
      id: 7,
      request_id: 'req-mcp',
      decision: 'approve',
    });
  });

  it('does not offer approval when the server is already attached', () => {
    render(
      createElement(RequestMcpServerToolBlock, {
        sessionId: 7,
        args: { name: 'docs' },
        result: toolResult({
          ok: true,
          already_attached: true,
          session_enabled: true,
          name: 'docs',
          url: 'https://mcp.example/mcp',
        }),
      })
    );
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText(/already attached/i)).toBeTruthy();
  });
});
