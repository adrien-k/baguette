import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import McpAgentSourceSubtitle from '../McpAgentSourceSubtitle.tsx';

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, className }) => `<a href="${to}" class="${className}">${children}</a>`,
}));

describe('McpAgentSourceSubtitle', () => {
  it('renders external MCP link to MCP settings', () => {
    const html = renderToStaticMarkup(
      createElement(McpAgentSourceSubtitle, {
        sender: { kind: 'external', label: 'Cursor', settings_tab: 'mcp' },
      })
    );
    expect(html).toContain('From');
    expect(html).toContain('Cursor');
    expect(html).toContain('/settings?tab=mcp');
  });

  it('defaults missing settings_tab to the MCP settings tab', () => {
    const html = renderToStaticMarkup(
      createElement(McpAgentSourceSubtitle, {
        sender: { kind: 'external', label: 'Baguette MCP' },
      })
    );
    expect(html).toContain('/settings?tab=mcp');
  });

  it('renders session and agent links', () => {
    const html = renderToStaticMarkup(
      createElement(McpAgentSourceSubtitle, {
        sender: {
          kind: 'session',
          session_id: 42,
          session_label: 'Orchestrator',
          repo_id: 3,
          agent_id: 9,
          agent_ref: 1,
          agent_name: 'Primary',
        },
      })
    );
    expect(html).toContain('Orchestrator');
    expect(html).toContain('/repos/3/sessions/42');
    expect(html).toContain('Primary');
    expect(html).toContain('agent=9');
  });

  it('renders To prefix for outgoing messages', () => {
    const html = renderToStaticMarkup(
      createElement(McpAgentSourceSubtitle, {
        prefix: 'To',
        sender: {
          kind: 'session',
          session_id: 7,
          session_label: 'Worker',
          is_global: true,
          agent_id: 12,
          agent_name: 'Primary',
        },
      })
    );
    expect(html).toContain('To');
    expect(html).toContain('/global/sessions/7');
    expect(html).toContain('agent=12');
  });

  it('omits session name when currentSessionId matches sender.session_id', () => {
    const html = renderToStaticMarkup(
      createElement(McpAgentSourceSubtitle, {
        prefix: 'From',
        currentSessionId: 42,
        sender: {
          kind: 'session',
          session_id: 42,
          session_label: 'Current Session',
          repo_id: 3,
          agent_id: 9,
          agent_ref: 2,
          agent_name: 'Helper',
        },
      })
    );
    expect(html).toContain('From');
    expect(html).not.toContain('Current Session');
    expect(html).toContain('Helper');
    expect(html).toContain('/repos/3/sessions/42?agent=9&amp;view=chat');
  });
});
