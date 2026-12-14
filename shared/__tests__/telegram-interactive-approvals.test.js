import { describe, expect, it } from 'vitest';
import {
  extractPendingMcpToolApproval,
  extractPendingSessionActionApproval,
  TELEGRAM_INTERACTIVE_APPROVAL_TOOLS,
} from '../telegram-interactive-approvals.js';

function toolCallMessage(tool, resultData, id = 10) {
  return {
    id,
    type: 'tool_call',
    message_json: JSON.stringify({
      type: 'tool_call',
      kind: 'mcp',
      name: `mcp__baguette__${tool}`,
      result: {
        status: 'ok',
        content: [{ type: 'text', text: JSON.stringify(resultData) }],
      },
    }),
  };
}

describe('telegram-interactive-approvals', () => {
  it('lists every approval-gated MCP tool with a Telegram handler', () => {
    const tools = TELEGRAM_INTERACTIVE_APPROVAL_TOOLS.map((e) => e.tool);
    expect(tools).toContain('RequestMcpServer');
    expect(tools).toContain('GitPush');
    for (const entry of TELEGRAM_INTERACTIVE_APPROVAL_TOOLS) {
      expect(entry.telegramHandler, entry.tool).toBeTruthy();
    }
  });

  it('extractPendingMcpToolApproval finds the latest pending RequestMcpServer row', () => {
    const messages = [
      toolCallMessage(
        'RequestMcpServer',
        { approval_requested: false, approval_outcome: 'approved' },
        1
      ),
      toolCallMessage(
        'RequestMcpServer',
        { approval_requested: true, request_id: 'req-1', name: 'docs' },
        2
      ),
    ];
    const found = extractPendingMcpToolApproval(messages, 'RequestMcpServer');
    expect(found?.rowId).toBe(2);
    expect(found?.data.name).toBe('docs');
  });

  it('extractPendingSessionActionApproval prefers the latest pending action', () => {
    const messages = [
      toolCallMessage(
        'CreateAgentMessage',
        {
          approval_requested: true,
          request_id: 'req-a',
          tool: 'CreateAgentMessage',
          summary: 'Ping session #2',
          target_session_id: 2,
        },
        5
      ),
    ];
    const found = extractPendingSessionActionApproval(messages);
    expect(found?.tool).toBe('CreateAgentMessage');
    expect(found?.data.request_id).toBe('req-a');
  });
});
