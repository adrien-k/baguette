import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CreateAgentMessageBlock from '../CreateAgentMessageBlock.tsx';
import BaguetteBlock from '../BaguetteBlock.tsx';
import McpAgentBlock from '../McpAgentBlock.tsx';
import MessageTimestamp from '../MessageTimestamp.tsx';

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, className }) => `<a href="${to}" class="${className}">${children}</a>`,
}));

vi.mock('../../MarkdownContent.jsx', () => ({
  default: ({ children }) => createElement('div', { 'data-markdown': 'true' }, children),
}));

vi.mock('../MessageTurnModelBadge.jsx', () => ({
  default: () => null,
}));

describe('CreateAgentMessageBlock', () => {
  it('renders outgoing MCP message with To link to target session and agent', () => {
    const html = renderToStaticMarkup(
      createElement(CreateAgentMessageBlock, {
        args: { session_id: 42, text: 'Please check the failing test' },
        result: JSON.stringify({
          ok: true,
          message_id: 99,
          session_id: 42,
          session_label: 'Fix auth bug',
          is_global: false,
          repo_id: 3,
          agent_id: 10,
          agent_ref: 1,
          agent_name: 'Primary',
        }),
      })
    );
    expect(html).toContain('MCP Agent');
    expect(html).toContain('To');
    expect(html).toContain('Fix auth bug');
    expect(html).toContain('/repos/3/sessions/42');
    expect(html).toContain('Primary');
    expect(html).toContain('agent=10');
    expect(html).toContain('Please check the failing test');
    expect(html).toContain('lucide-arrow-up-right');
  });

  it('renders scheduled and error badges when applicable', () => {
    const scheduledHtml = renderToStaticMarkup(
      createElement(CreateAgentMessageBlock, {
        args: { session_id: 42, text: 'Ping later', send_at: '2026-12-01T10:00:00Z' },
        result: JSON.stringify({
          ok: true,
          scheduled: true,
          session_id: 42,
          session_label: 'Fix auth bug',
          is_global: true,
        }),
      })
    );
    expect(scheduledHtml).toContain('Scheduled');
    expect(scheduledHtml).toContain('/global/sessions/42');

    const errorHtml = renderToStaticMarkup(
      createElement(CreateAgentMessageBlock, {
        args: { session_id: 42, text: 'Ping' },
        result: JSON.stringify({ ok: false, error: 'Session not found' }),
        isError: true,
      })
    );
    expect(errorHtml).toContain('error');
    expect(errorHtml).toContain('Session not found');
  });
});

describe('BaguetteBlock cross-session notifications', () => {
  it('renders From link and incoming icon when mcp_sender is present', () => {
    const html = renderToStaticMarkup(
      createElement(BaguetteBlock, {
        message: {
          title: 'Session "Worker" finished',
          content: 'Session "Worker" (#7) finished with status completed.',
          created_at: '2026-11-30T11:00:00.000Z',
          mcp_sender: {
            kind: 'session',
            session_id: 7,
            session_label: 'Worker',
            is_global: false,
            repo_id: 5,
            agent_id: 21,
            agent_ref: 1,
            agent_name: 'Primary',
          },
        },
      })
    );
    expect(html).toContain('Baguette');
    expect(html).toContain('From');
    expect(html).toContain('Worker');
    expect(html).toContain('/repos/5/sessions/7');
    expect(html).toContain('Primary');
    expect(html).toContain('agent=21');
    expect(html).toContain('lucide-arrow-down-left');
  });

  it('falls back to collapsed InjectedUserTurnBlock without mcp_sender', () => {
    const html = renderToStaticMarkup(
      createElement(BaguetteBlock, {
        message: {
          title: 'Subagent Helper finished',
          content: 'Done.',
          created_at: '2026-11-30T11:00:00.000Z',
        },
      })
    );
    expect(html).toContain('Baguette');
    expect(html).toContain('Subagent Helper finished');
    expect(html).not.toContain('lucide-arrow-down-left');
  });
});

describe('McpAgentBlock', () => {
  it('renders incoming arrow icon and From link', () => {
    const html = renderToStaticMarkup(
      createElement(McpAgentBlock, {
        message: {
          content: 'Hello from orchestrator',
          created_at: '2026-11-30T11:00:00.000Z',
          mcp_sender: {
            kind: 'session',
            session_id: 1,
            session_label: 'Orchestrator',
            is_global: true,
            agent_id: 2,
            agent_name: 'Primary',
          },
        },
      })
    );
    expect(html).toContain('lucide-arrow-down-left');
    expect(html).toContain('From');
    expect(html).toContain('/global/sessions/1');
  });
});

describe('MessageTimestamp', () => {
  it('always includes text-xs sizing', () => {
    const html = renderToStaticMarkup(
      createElement(MessageTimestamp, {
        createdAt: '2026-11-30T11:00:00.000Z',
        className: 'text-faint font-normal shrink-0',
      })
    );
    expect(html).toContain('text-xs text-faint font-normal shrink-0');
  });
});
