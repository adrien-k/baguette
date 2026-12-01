import { describe, it, expect } from 'vitest';
import { ok } from '../../server/services/baguette-mcp-tool-result.js';
import {
  acpBuildToolCallComplete,
  acpBuildToolCallStart,
} from '../../server/agent-sdks/acp-mapping.ts';
import {
  collectInteractiveToolsForDock,
  createSessionAwaitingApproval,
  gitPushAwaitingApproval,
  requestMcpServerAwaitingApproval,
  isInteractiveDockToolCall,
  sessionActionAwaitingApproval,
} from '../interactive-tools-dock.js';

function mcpCall(id, tool, args = {}, result = { ok: true, markdown: '# Plan' }) {
  return {
    type: 'tool_call',
    id: 10,
    call_id: id,
    name: `mcp__baguette__${tool}`,
    kind: 'mcp',
    args: { tool, ...args },
    result,
    tool_status: 'completed',
    status: 'completed',
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function askCall(id, questions) {
  return {
    type: 'tool_call',
    id: 11,
    call_id: id,
    name: 'AskUserQuestions',
    kind: 'ask_user',
    args: { questions },
    result: { status: 'awaiting_user_answer' },
    tool_status: 'completed',
    status: 'completed',
    created_at: '2026-01-01T00:01:00.000Z',
  };
}

describe('collectInteractiveToolsForDock', () => {
  it('pins only the latest interactive CreatePlan or EditPlan in the turn', () => {
    const messages = [
      { type: 'user', content: 'go' },
      mcpCall('plan1', 'CreatePlan', { markdown: '# First' }),
      mcpCall('plan2', 'EditPlan', { patches: [] }, { ok: true, markdown: '# Updated' }),
    ];
    const dock = collectInteractiveToolsForDock(messages);
    expect(dock).toHaveLength(1);
    expect(dock[0].id).toBe('plan2');
  });

  it('skips non-interactive plans', () => {
    const messages = [
      { type: 'user', content: 'go' },
      mcpCall('plan1', 'CreatePlan', { markdown: '# x', interactive: false }),
    ];
    expect(collectInteractiveToolsForDock(messages)).toEqual([]);
  });

  it('unpins plan after a human user reply', () => {
    const messages = [
      { type: 'user', content: 'go' },
      mcpCall('plan1', 'CreatePlan'),
      { type: 'user', content: 'Proceed with the plan.' },
    ];
    expect(collectInteractiveToolsForDock(messages)).toEqual([]);
  });

  it('pins only the latest unanswered AskUserQuestions in the turn', () => {
    const messages = [
      { type: 'user', content: 'go' },
      askCall('ask1', [{ question: 'First?' }]),
      askCall('ask2', [{ question: 'Second?' }]),
    ];
    const dock = collectInteractiveToolsForDock(messages);
    expect(dock).toHaveLength(1);
    expect(dock[0].id).toBe('ask2');
  });

  it('pins CreateSession while approval is requested', () => {
    const messages = [
      { type: 'user', content: 'start one' },
      mcpCall(
        'create1',
        'CreateSession',
        { initial_prompt: 'hello' },
        { ok: true, approval_requested: true, model: 'sonnet', request_id: 'req-cs' }
      ),
    ];
    const dock = collectInteractiveToolsForDock(messages);
    expect(dock).toHaveLength(1);
    expect(dock[0].id).toBe('create1');
  });

  it('pins RequestMcpServer while approval is requested', () => {
    const messages = [
      { type: 'user', content: 'need docs' },
      mcpCall(
        'mcp1',
        'RequestMcpServer',
        { name: 'docs' },
        { ok: true, approval_requested: true, request_id: 'req-mcp', name: 'docs' }
      ),
    ];
    const dock = collectInteractiveToolsForDock(messages);
    expect(dock).toHaveLength(1);
    expect(dock[0].id).toBe('mcp1');
    expect(requestMcpServerAwaitingApproval(messages[1])).toBe(true);
  });

  it('does not pin RequestMcpServer after it is approved', () => {
    const messages = [
      { type: 'user', content: 'need docs' },
      mcpCall(
        'mcp1',
        'RequestMcpServer',
        { name: 'docs' },
        { ok: true, approval_requested: false, approval_outcome: 'approved', name: 'docs' }
      ),
    ];
    expect(collectInteractiveToolsForDock(messages)).toEqual([]);
  });

  it('pins GitPush while approval is requested', () => {
    const messages = [
      { type: 'user', content: 'push' },
      mcpCall(
        'push1',
        'GitPush',
        { reason: 'ship' },
        { ok: true, approval_requested: true, message: 'approval' }
      ),
    ];
    const dock = collectInteractiveToolsForDock(messages);
    expect(dock).toHaveLength(1);
    expect(dock[0].id).toBe('push1');
  });

  it('does not pin GitPush after canceled on ok() envelope shape', () => {
    const inner = JSON.stringify({
      ok: true,
      approval_requested: true,
      request_id: 'req-3',
    });
    const messages = [
      { type: 'user', content: 'push' },
      mcpCall(
        'push-envelope-canceled',
        'GitPush',
        {},
        {
          status: 'ok',
          content: inner,
          data: {
            content: [{ type: 'text', text: inner }],
            approval_requested: false,
            approval_outcome: 'canceled',
          },
        }
      ),
    ];
    expect(collectInteractiveToolsForDock(messages)).toEqual([]);
  });

  it('does not pin GitPush after approval outcome is stored', () => {
    const messages = [
      { type: 'user', content: 'push' },
      mcpCall(
        'push1',
        'GitPush',
        {},
        { ok: true, approval_requested: false, approval_outcome: 'canceled' }
      ),
    ];
    expect(collectInteractiveToolsForDock(messages)).toEqual([]);
  });

  it('ignores interactive tools from a previous turn', () => {
    const messages = [
      { type: 'user', content: 'first' },
      mcpCall('old-plan', 'CreatePlan'),
      { type: 'user', content: 'second' },
      { type: 'assistant', blocks: [{ type: 'text', text: 'ok' }] },
    ];
    expect(collectInteractiveToolsForDock(messages)).toEqual([]);
  });

  it('pins GitPush persisted through acpBuildToolCallComplete on ok() envelope', () => {
    const start = acpBuildToolCallStart('push-envelope', 'mcp__baguette__GitPush', {
      tool: 'GitPush',
      reason: 'ship',
    });
    const done = acpBuildToolCallComplete(start, {
      rawResult: ok({ approval_requested: true, request_id: 'req-1' }),
    });
    const msg = {
      type: 'tool_call',
      id: 20,
      call_id: 'push-envelope',
      name: 'mcp__baguette__GitPush',
      kind: 'mcp',
      args: { tool: 'GitPush' },
      result: done.result,
      tool_status: 'completed',
      status: 'completed',
      created_at: '2026-01-01T00:00:00.000Z',
    };
    expect(gitPushAwaitingApproval(msg)).toBe(true);
    const dock = collectInteractiveToolsForDock([{ type: 'user', content: 'push' }, msg]);
    expect(dock).toHaveLength(1);
    expect(dock[0].id).toBe('push-envelope');
  });

  it('unpins a pending approval after a human chat message', () => {
    const push = mcpCall(
      'push1',
      'GitPush',
      {},
      { ok: true, approval_requested: true, request_id: 'req-2' }
    );
    const create = mcpCall(
      'create1',
      'CreateSession',
      {},
      { ok: true, approval_requested: true, request_id: 'req-cs' }
    );
    const send = mcpCall(
      'send1',
      'CreateAgentMessage',
      {},
      { ok: true, approval_requested: true, request_id: 'req-send' }
    );
    const pending = [{ type: 'user', content: 'ship it' }, push, create, send];
    expect(collectInteractiveToolsForDock(pending).map((d) => d.id)).toEqual([
      'push1',
      'create1',
      'send1',
    ]);
    const afterChat = [...pending, { type: 'user', content: 'also update the PR title' }];
    expect(collectInteractiveToolsForDock(afterChat)).toEqual([]);
  });

  it('keeps a pending approval pinned after MCP or Baguette messages', () => {
    const push = mcpCall(
      'push1',
      'GitPush',
      {},
      { ok: true, approval_requested: true, request_id: 'req-2' }
    );
    const messages = [
      { type: 'user', content: 'push' },
      push,
      { type: 'user', source: 'mcp', subtype: 'mcp', content: 'from another agent' },
      {
        type: 'user',
        source: 'baguette',
        subtype: 'baguette',
        content: 'Session "other" finished.',
        mcp_sender: { kind: 'session', session_id: 99, session_label: 'other' },
      },
      {
        type: 'user',
        source: 'baguette',
        subtype: 'baguette',
        content: 'Subagent finished.',
        mcp_sender: { kind: 'session', session_id: 1, session_label: 'this' },
      },
    ];
    const dock = collectInteractiveToolsForDock(messages);
    expect(dock).toHaveLength(1);
    expect(dock[0].id).toBe('push1');
  });

  it('pins CreateSession and CreateSessionMessage while approval is requested and unpins once resolved', () => {
    const startCreate = acpBuildToolCallStart('create-1', 'mcp__baguette__CreateSession', {
      tool: 'CreateSession',
      repo_id: 1,
      base_branch: 'main',
      initial_prompt: 'Build feature',
    });
    const doneCreate = acpBuildToolCallComplete(startCreate, {
      rawResult: ok({ approval_requested: true, request_id: 'req-create-1' }),
    });
    const createMsg = {
      type: 'tool_call',
      id: 30,
      call_id: 'create-1',
      name: 'mcp__baguette__CreateSession',
      kind: 'mcp',
      args: { tool: 'CreateSession' },
      result: doneCreate.result,
      tool_status: 'completed',
      status: 'completed',
      created_at: '2026-01-01T00:02:00.000Z',
    };
    const sendMsg = mcpCall(
      'send-1',
      'CreateSessionMessage',
      { session_id: 2, text: 'hi' },
      { ok: true, approval_requested: true, request_id: 'req-send-1' }
    );

    expect(createSessionAwaitingApproval(createMsg)).toBe(true);
    expect(sessionActionAwaitingApproval(sendMsg)).toBe(true);
    expect(isInteractiveDockToolCall(createMsg)).toBe(true);
    expect(isInteractiveDockToolCall(sendMsg)).toBe(true);

    const dock = collectInteractiveToolsForDock([
      { type: 'user', content: 'do it' },
      createMsg,
      sendMsg,
    ]);
    expect(dock.map((d) => d.id)).toEqual(['create-1', 'send-1']);

    const resolvedCreate = mcpCall(
      'create-1',
      'CreateSession',
      {},
      { ok: true, approval_requested: false, approval_outcome: 'created' }
    );
    const resolvedSend = mcpCall(
      'send-1',
      'CreateSessionMessage',
      {},
      { ok: true, approval_requested: false, approval_outcome: 'denied' }
    );
    expect(createSessionAwaitingApproval(resolvedCreate)).toBe(false);
    expect(sessionActionAwaitingApproval(resolvedSend)).toBe(false);
    expect(
      collectInteractiveToolsForDock([
        { type: 'user', content: 'do it' },
        resolvedCreate,
        resolvedSend,
      ])
    ).toEqual([]);
  });
});
