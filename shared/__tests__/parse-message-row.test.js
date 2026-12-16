import { describe, it, expect } from 'vitest';
import { parseMessageRow } from '../parse-message-row.ts';

const baseRow = {
  turn_id: null,
  tool_call_id: null,
  tool_status: null,
  tool_started_at: null,
  tool_ended_at: null,
  created_at: '2026-01-01T00:00:00Z',
  total_cost_usd: null,
};

describe('parseMessageRow', () => {
  it('parses typed MCP user rows', () => {
    const view = parseMessageRow({
      id: 1,
      session_id: 2,
      type: 'user',
      subtype: 'mcp',
      message_json: JSON.stringify({
        type: 'user',
        source: 'mcp',
        content: 'ping',
      }),
      ...baseRow,
    });
    expect(view.type).toBe('user');
    expect(view.content).toBe('ping');
    expect(view.source).toBe('mcp');
  });

  it('passes mcp_sender through on MCP user rows', () => {
    const sender = { kind: 'external', label: 'Baguette MCP', settings_tab: 'integrations' };
    const view = parseMessageRow({
      id: 1,
      session_id: 2,
      type: 'user',
      subtype: 'mcp',
      message_json: JSON.stringify({
        type: 'user',
        source: 'mcp',
        content: 'ping',
        mcp_sender: sender,
      }),
      ...baseRow,
    });
    expect(view.mcp_sender).toEqual(sender);
  });

  it('normalizes legacy MCP SDK envelope to typed user view', () => {
    const view = parseMessageRow({
      id: 1,
      session_id: 2,
      type: 'user',
      subtype: 'mcp',
      message_json: JSON.stringify({
        type: 'user',
        source: 'mcp',
        message: { role: 'user', content: 'hello mcp' },
      }),
      ...baseRow,
    });
    expect(view.content).toBe('hello mcp');
  });

  it('parses thinking_tokens system rows', () => {
    const view = parseMessageRow({
      id: 3,
      session_id: 2,
      type: 'system',
      subtype: 'thinking_tokens',
      message_json: JSON.stringify({
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 1200,
      }),
      ...baseRow,
    });
    expect(view.type).toBe('system');
    expect(view.subtype).toBe('thinking_tokens');
    expect(view.estimated_tokens).toBe(1200);
  });

  it('coerces legacy assistant SDK rows to typed blocks', () => {
    const view = parseMessageRow({
      id: 4,
      session_id: 2,
      type: 'assistant',
      subtype: null,
      message_json: JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Hello' }] },
      }),
      ...baseRow,
    });
    expect(view.type).toBe('assistant');
    expect(view.blocks[0].text).toBe('Hello');
  });

  it('parses user rows with file_reference blocks', () => {
    const view = parseMessageRow({
      id: 6,
      session_id: 2,
      type: 'user',
      subtype: null,
      message_json: JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'file_reference',
              path: 'lib/x.ts',
              line: 3,
              short_sha: 'abc1234',
              change: 'removed',
            },
            { type: 'text', text: 'please check' },
          ],
        },
      }),
      ...baseRow,
    });
    expect(view.type).toBe('user');
    expect(view.content).toEqual([
      {
        type: 'file_reference',
        path: 'lib/x.ts',
        line: 3,
        short_sha: 'abc1234',
        change: 'removed',
      },
      { type: 'text', text: 'please check' },
    ]);
  });

  it('parses legacy Pi tool rows stored as system type', () => {
    const view = parseMessageRow({
      id: 1647,
      session_id: 29,
      type: 'system',
      subtype: null,
      message_json: JSON.stringify({
        kind: 'mcp',
        name: 'CurrentSessionInfo',
        args: {},
        result: { content: [{ type: 'text', text: 'ok' }] },
        status: 'completed',
      }),
      ...baseRow,
    });
    expect(view.type).toBe('tool_call');
    expect(view.name).toBe('CurrentSessionInfo');
    expect(view.status).toBe('completed');
  });

  it('rewrites persisted generic call_mcp_tool rows to baguette MCP', () => {
    const view = parseMessageRow({
      id: 8,
      session_id: 2,
      type: 'tool_call',
      subtype: null,
      message_json: JSON.stringify({
        type: 'tool_call',
        kind: 'generic',
        name: 'call_mcp_tool',
        status: 'completed',
        args: {
          label: 'call_mcp_tool',
          detail: null,
          input: {
            Arguments: { label: 'run-e2e', args: ['e2e/slack.spec.js'] },
            ServerName: 'baguette',
            ToolName: 'RunTask',
          },
        },
        result: {
          status: 'ok',
          error_message: null,
          content: '{"ok":true,"taskId":84}',
        },
      }),
      ...baseRow,
      tool_status: 'completed',
    });
    expect(view.type).toBe('tool_call');
    expect(view.kind).toBe('mcp');
    expect(view.name).toBe('mcp__baguette__RunTask');
    expect(view.args).toEqual({
      tool: 'RunTask',
      label: 'run-e2e',
      args: ['e2e/slack.spec.js'],
    });
  });

  it('lifts Codex nested AskUserQuestions arguments into args.questions', () => {
    const questions = [{ question: 'Address the review?', options: [{ label: 'Yes' }] }];
    const view = parseMessageRow({
      id: 9,
      session_id: 2,
      type: 'tool_call',
      subtype: null,
      message_json: JSON.stringify({
        type: 'tool_call',
        kind: 'ask_user',
        name: 'mcp__baguette__AskUserQuestions',
        status: 'completed',
        args: { tool: 'AskUserQuestions', arguments: { questions } },
        result: { status: 'ok', error_message: null },
      }),
      ...baseRow,
      tool_status: 'completed',
    });
    expect(view.kind).toBe('ask_user');
    expect(view.args.questions).toEqual(questions);
  });

  it('recovers AskUserQuestions from a Codex MCP result when args.questions is empty', () => {
    const questions = [{ question: 'Proceed?' }];
    const view = parseMessageRow({
      id: 10,
      session_id: 2,
      type: 'tool_call',
      subtype: null,
      message_json: JSON.stringify({
        type: 'tool_call',
        kind: 'ask_user',
        name: 'mcp__baguette__AskUserQuestions',
        status: 'completed',
        args: { questions: [] },
        result: {
          status: 'ok',
          error_message: null,
          content: JSON.stringify({
            result: {
              content: [{ type: 'text', text: JSON.stringify({ ok: true, questions }) }],
            },
            error: null,
          }),
          data: {
            result: {
              content: [{ type: 'text', text: JSON.stringify({ ok: true, questions }) }],
            },
            error: null,
          },
        },
      }),
      ...baseRow,
      tool_status: 'completed',
    });
    expect(view.args.questions).toEqual(questions);
  });

  it('hides tool-result carrier user rows', () => {
    const view = parseMessageRow({
      id: 5,
      session_id: 2,
      type: 'user',
      subtype: null,
      message_json: JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] },
      }),
      ...baseRow,
    });
    expect(view.type).toBe('tool_result_carrier');
  });
});
