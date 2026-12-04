import { describe, it, expect } from 'vitest';
import {
  groupChatDisplayMessages,
  isChatAnchorMessage,
  isChatGroupBoundary,
  isChatWorkMessage,
  isTurnReplyAssistantMessage,
  isActiveTurnWorkDisplayGroup,
  messageContainsPrUpsert,
} from '../chat-display-groups.js';

function toolCallRow(id, extras = {}) {
  return { type: 'tool_call', name: 'Read', id, call_id: String(id), ...extras };
}

describe('chat display grouping', () => {
  it('classifies assistant with text as anchor and tool-only as work', () => {
    expect(
      isChatAnchorMessage({
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Hi' }] },
      })
    ).toBe(true);
    expect(
      isChatWorkMessage({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: '1' }] },
      })
    ).toBe(true);
  });

  it('detects PrUpsert but keeps it inside Worked (not a group boundary)', () => {
    const prUpsert = {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', name: 'mcp__baguette__PrUpsert', id: 'pr' }],
      },
    };
    expect(messageContainsPrUpsert(prUpsert)).toBe(true);
    expect(isChatGroupBoundary(prUpsert)).toBe(false);
    expect(isChatWorkMessage(prUpsert)).toBe(true);
  });

  it('detects Cursor mcp meta-tool PrUpsert as work, not a boundary', () => {
    const prUpsert = {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'mcp',
            id: 'pr',
            input: { toolName: 'PrUpsert', args: { title: 't', description: 'd' } },
          },
        ],
      },
    };
    expect(messageContainsPrUpsert(prUpsert)).toBe(true);
    expect(isChatGroupBoundary(prUpsert)).toBe(false);
    expect(isChatWorkMessage(prUpsert)).toBe(true);
  });

  it('detects UpdateSession as work, not a boundary', () => {
    const updateSession = {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'mcp',
            id: 'upd',
            input: { toolName: 'UpdateSession', args: { label: 't', description: 'd' } },
          },
        ],
      },
    };
    expect(messageContainsPrUpsert(updateSession)).toBe(true);
    expect(isChatGroupBoundary(updateSession)).toBe(false);
    expect(isChatWorkMessage(updateSession)).toBe(true);
  });

  it('detects typed tool_call PrUpsert as work, not a boundary', () => {
    const prUpsert = {
      type: 'tool_call',
      name: 'mcp__baguette__PrUpsert',
      id: 1,
      call_id: 'pr',
    };
    expect(messageContainsPrUpsert(prUpsert)).toBe(true);
    expect(isChatGroupBoundary(prUpsert)).toBe(false);
    expect(isChatWorkMessage(prUpsert)).toBe(true);
  });

  it('folds CreatePlan into a surrounding Worked group', () => {
    const manyTools = Array.from({ length: 6 }, (_, i) => ({
      type: 'tool_use',
      name: 'Bash',
      id: `b${i}`,
    }));
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: manyTools } },
      {
        type: 'tool_call',
        kind: 'mcp',
        name: 'mcp__baguette__CreatePlan',
        args: { tool: 'CreatePlan', markdown: '# Plan' },
        id: 'plan',
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(7);
  });

  it('folds AskUserQuestions (ask_user) into a Worked group', () => {
    const manyTools = Array.from({ length: 6 }, (_, i) => ({
      type: 'tool_use',
      name: 'Bash',
      id: `b${i}`,
    }));
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: manyTools } },
      {
        type: 'tool_call',
        kind: 'ask_user',
        name: 'AskUserQuestions',
        args: { questions: [{ question: 'Pick one', options: [{ label: 'A' }] }] },
        id: 'ask',
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(7);
  });

  it('treats CreateIssue as a regular work tool (not a group boundary)', () => {
    const createIssue = {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'mcp',
            id: 'iss',
            input: { toolName: 'CreateIssue', args: { severity: 'high', title: 'Leak' } },
          },
        ],
      },
    };
    expect(isChatGroupBoundary(createIssue)).toBe(false);
    expect(isChatWorkMessage(createIssue)).toBe(true);
  });

  it('collapses PrUpsert/UpdateSession into a surrounding Worked group', () => {
    const manyTools = Array.from({ length: 6 }, (_, i) => ({
      type: 'tool_use',
      name: 'Bash',
      id: `b${i}`,
    }));
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: manyTools } },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'mcp', id: 'pr', input: { toolName: 'PrUpsert' } }],
        },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(7);
  });

  it('shows a carried assistant placeholder outside the Worked group', () => {
    const messages = [
      { type: 'turn_result', status: 'ok' },
      { type: 'system', subtype: 'status', status: 'Context cleared' },
      { type: 'system', subtype: 'carried_assistant', status: 'Previous assistant message' },
      { type: 'user', source: 'loop', subtype: 'loop', content: 'Check again' },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'message', 'message', 'message']);
    expect(grouped[2].message.subtype).toBe('carried_assistant');
  });

  it('keeps the previous assistant reply outside Worked when a carried placeholder follows', () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      toolCallRow(1),
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'I updated the lockfile.' }] },
      },
      { type: 'turn_result', status: 'ok' },
      { type: 'system', subtype: 'status', status: 'Context cleared' },
      { type: 'system', subtype: 'carried_assistant', status: 'Previous assistant message' },
      { type: 'user', source: 'loop', subtype: 'loop', content: 'Check again' },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual([
      'message',
      'work',
      'message',
      'message',
      'message',
      'message',
      'message',
    ]);
    expect(grouped[1].messages.some((m) => m.type === 'assistant')).toBe(false);
    expect(grouped[2].message.message.content[0].text).toBe('I updated the lockfile.');
    expect(grouped[5].message.subtype).toBe('carried_assistant');
  });

  it('always groups work between anchors even with few tool calls', () => {
    const messages = [
      { type: 'user', message: { content: 'go' }, created_at: '2026-01-01T00:00:00Z' },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'a' }] },
        created_at: '2026-01-01T00:00:10Z',
      },
      { type: 'result', subtype: 'success', created_at: '2026-01-01T00:01:00Z' },
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Done' }] },
        created_at: '2026-01-01T00:01:05Z',
      },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message', 'message']);
    expect(grouped[1].callCount).toBe(1);
    expect(grouped[2].message.subtype).toBe('success');
  });

  it('groups tool work before a final assistant reply', () => {
    const toolBlocks = Array.from({ length: 6 }, (_, i) => ({
      type: 'tool_use',
      name: 'Bash',
      id: `t${i}`,
    }));
    const messages = [
      { type: 'user', message: { content: 'go' }, created_at: '2026-01-01T00:00:00Z' },
      {
        type: 'assistant',
        message: { content: toolBlocks },
        created_at: '2026-01-01T00:00:10Z',
      },
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Done' }] },
        created_at: '2026-01-01T00:01:05Z',
      },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped).toHaveLength(3);
    expect(grouped[1].kind).toBe('work');
    expect(grouped[1].callCount).toBe(6);
  });

  it('folds PrUpsert and trailing tools into one Worked group before the final reply', () => {
    const fewTools = [{ type: 'tool_use', name: 'Read', id: 'r1' }];
    const manyTools = Array.from({ length: 6 }, (_, i) => ({
      type: 'tool_use',
      name: 'Bash',
      id: `b${i}`,
    }));
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: manyTools } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'mcp__baguette__PrUpsert', id: 'pr' }] },
      },
      { type: 'assistant', message: { content: fewTools } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    const kinds = grouped.map((g) => g.kind);
    expect(kinds).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(8);
  });

  it('folds multiple PrUpsert calls into the same Worked group', () => {
    const manyTools = Array.from({ length: 6 }, (_, i) => ({
      type: 'tool_use',
      name: 'Bash',
      id: `b${i}`,
    }));
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: manyTools } },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'mcp__baguette__PrUpsert', id: 'pr1' }],
        },
      },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'mcp', id: 'pr2', input: { toolName: 'PrUpsert' } }],
        },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(8);
  });

  it('groups trailing work while the turn is still open', () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', id: 'a' }] },
      },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work']);
    expect(grouped[1].callCount).toBe(1);
  });

  it('groups all tool calls in an open work run', () => {
    const total = 15;
    const messages = [
      { type: 'user', message: { content: 'go' } },
      ...Array.from({ length: total }, (_, i) => toolCallRow(i + 1)),
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work']);
    expect(grouped[1].callCount).toBe(total);
  });

  it('groups a completed run with many tool calls before the final reply', () => {
    const total = 14;
    const messages = [
      { type: 'user', message: { content: 'go' } },
      ...Array.from({ length: total }, (_, i) => toolCallRow(i + 1)),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(total);
  });

  it('folds StartSubagent into a surrounding Worked group', () => {
    const manyTools = Array.from({ length: 6 }, (_, i) => ({
      type: 'tool_use',
      name: 'Bash',
      id: `b${i}`,
    }));
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: manyTools } },
      {
        type: 'tool_call',
        kind: 'mcp',
        name: 'mcp__baguette__StartSubagent',
        args: { tool: 'StartSubagent', name: 'Scout' },
        id: 'sub',
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(7);
  });

  it('treats StartSubagent as work, not a group boundary', () => {
    const startSubagent = {
      type: 'tool_call',
      kind: 'mcp',
      name: 'mcp__baguette__StartSubagent',
      args: { tool: 'StartSubagent', name: 'Scout' },
      id: 'sub',
    };
    expect(isChatGroupBoundary(startSubagent)).toBe(false);
    expect(isChatWorkMessage(startSubagent)).toBe(true);
  });

  it('folds ConfigureMcpServer into a surrounding Worked group', () => {
    const manyTools = Array.from({ length: 6 }, (_, i) => ({
      type: 'tool_use',
      name: 'Bash',
      id: `b${i}`,
    }));
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: manyTools } },
      {
        type: 'tool_call',
        kind: 'mcp',
        name: 'mcp__baguette__ConfigureMcpServer',
        args: { name: 'docs' },
        id: 'cfg',
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(7);
  });

  it('treats ConfigureMcpServer as work, not a group boundary', () => {
    const configureServer = {
      type: 'tool_call',
      kind: 'mcp',
      name: 'mcp__baguette__ConfigureMcpServer',
      args: { name: 'docs', start_oauth: true },
      id: 'cfg',
    };
    expect(isChatGroupBoundary(configureServer)).toBe(false);
    expect(isChatWorkMessage(configureServer)).toBe(true);
  });

  it('treats Cursor mcp meta-tool ConfigureMcpServer as work, not a boundary', () => {
    const configureServer = {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'mcp',
            id: 'cfg',
            input: { toolName: 'ConfigureMcpServer', args: { name: 'docs', start_oauth: true } },
          },
        ],
      },
    };
    expect(isChatGroupBoundary(configureServer)).toBe(false);
    expect(isChatWorkMessage(configureServer)).toBe(true);
  });

  it('treats turn_reply assistant as the turn anchor without scanning ahead', () => {
    const mid = {
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Halfway' }] },
    };
    const final = {
      type: 'assistant',
      turn_reply: true,
      blocks: [{ type: 'text', text: 'Done' }],
    };
    expect(isTurnReplyAssistantMessage(final)).toBe(true);
    expect(isChatGroupBoundary(final)).toBe(true);
    expect(isChatWorkMessage(mid, { index: 1, turnLastAnchors: [3, 3, 3, -1] })).toBe(true);
    const messages = [{ type: 'user', message: { content: 'go' } }, mid, toolCallRow(1), final];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[2].message.turn_reply).toBe(true);
  });

  it('folds mid-turn assistant messages into Worked; only the last stays visible', () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Starting' }] } },
      toolCallRow(1),
      toolCallRow(2),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Halfway' }] } },
      toolCallRow(3),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'All done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(3);
    expect(grouped[1].messages.map((m) => m.type)).toEqual([
      'assistant',
      'tool_call',
      'tool_call',
      'assistant',
      'tool_call',
    ]);
    expect(grouped[2].message.message.content[0].text).toBe('All done');
  });

  it("keeps a turn's only assistant message visible (no mid-turn folding)", () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'message']);
  });

  it('folds consecutive mid-turn assistant texts even without tool calls', () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'First' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Second' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(0);
    expect(grouped[1].messages[0].message.content[0].text).toBe('First');
    expect(grouped[2].message.message.content[0].text).toBe('Second');
  });

  it('groups mid-turn work while the turn streams (no later anchor yet)', () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Working…' }] } },
      toolCallRow(1),
      toolCallRow(2),
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work']);
    expect(grouped[1].callCount).toBe(2);
  });

  it('keeps turn_result (Completed) outside the Worked group', () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Investigating…' }] } },
      toolCallRow(1),
      { type: 'assistant', turn_reply: true, blocks: [{ type: 'text', text: 'Done' }] },
      { type: 'turn_result', status: 'ok', total_cost_usd: 0.01 },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message', 'message']);
    expect(grouped[1].callCount).toBe(1);
    expect(grouped[3].message.type).toBe('turn_result');
  });

  it('keeps steering user messages outside Worked with one tool run (shared turn_id)', () => {
    const messages = [
      { type: 'user', message: { content: 'go' }, turn_id: 10 },
      toolCallRow(1),
      {
        type: 'user',
        message: { content: 'also check tests' },
        turn_id: 10,
        force: true,
      },
      toolCallRow(2),
      { type: 'assistant', turn_reply: true, blocks: [{ type: 'text', text: 'Done' }] },
      { type: 'turn_result', status: 'ok', total_cost_usd: null },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual([
      'message',
      'message',
      'work',
      'message',
      'message',
    ]);
    expect(grouped[1].message.message.content).toBe('also check tests');
    expect(grouped[2].callCount).toBe(2);
    expect(grouped[2].messages.some((m) => m.type === 'user')).toBe(false);
  });

  it('still folds same-turn Baguette follow-ups into Worked when not steering', () => {
    const messages = [
      { type: 'user', message: { content: 'go' }, turn_id: 10 },
      toolCallRow(1),
      {
        type: 'user',
        message: { content: 'baguette nudge' },
        turn_id: 10,
        source: 'baguette',
      },
      toolCallRow(2),
      { type: 'assistant', turn_reply: true, blocks: [{ type: 'text', text: 'Done' }] },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(2);
    expect(grouped[1].messages.some((m) => m.type === 'user')).toBe(true);
  });

  it('treats turn_result as a boundary, not work', () => {
    const done = { type: 'turn_result', status: 'ok', total_cost_usd: null };
    expect(isChatWorkMessage(done)).toBe(false);
    expect(isChatGroupBoundary(done)).toBe(true);
  });

  it('folds mid-turn assistants independently per turn', () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'First mid' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'First final' }] } },
      { type: 'user', message: { content: 'again' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Second mid' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Second final' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual([
      'message',
      'work',
      'message',
      'message',
      'work',
      'message',
    ]);
    expect(grouped[1].messages[0].message.content[0].text).toBe('First mid');
    expect(grouped[4].messages[0].message.content[0].text).toBe('Second mid');
  });

  it('does not fold mid-turn assistants inside an expanded Worked group', () => {
    const run = [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Starting' }] } },
      toolCallRow(1),
      toolCallRow(2),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Halfway' }] } },
      toolCallRow(3),
    ];
    const grouped = groupChatDisplayMessages(run, { foldMidTurnAssistants: false });
    expect(grouped.every((g) => g.kind === 'message')).toBe(true);
    expect(grouped).toHaveLength(run.length);
  });

  it('exposes mid-turn folding through the boundary and work helpers', () => {
    const first = { type: 'assistant', message: { content: [{ type: 'text', text: 'A' }] } };
    const second = { type: 'assistant', message: { content: [{ type: 'text', text: 'B' }] } };
    const messages = [{ type: 'user', message: { content: 'go' } }, first, second];
    // Backward-computed turn pointers: index 1 folds into index 2.
    const turnLastAnchors = [-1, 2, -1];
    const context = (index) => ({ messages, index, turnLastAnchors });
    expect(isChatWorkMessage(first, context(1))).toBe(true);
    expect(isChatGroupBoundary(first, context(1))).toBe(false);
    expect(isChatWorkMessage(second, context(2))).toBe(false);
    expect(isChatGroupBoundary(second, context(2))).toBe(true);
  });

  it('folds a mid-turn assistant that carries AskUserQuestions into Worked', () => {
    const messages = [
      { type: 'user', message: { content: 'go' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Pick one' },
            { type: 'tool_use', name: 'AskUserQuestions', id: 'ask' },
          ],
        },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message']);
    expect(grouped[1].callCount).toBe(1);
  });

  it('treats Cursor mcp meta-tool StartSubagent as work, not a boundary', () => {
    const startSubagent = {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'mcp',
            id: 'sub',
            input: { toolName: 'StartSubagent', args: { name: 'Scout' } },
          },
        ],
      },
    };
    expect(isChatGroupBoundary(startSubagent)).toBe(false);
    expect(isChatWorkMessage(startSubagent)).toBe(true);
  });

  it('detects when a trailing Worked group is superseded by a new user turn', () => {
    const messages = [
      { type: 'user', turn_id: 1, message: { content: 'first' } },
      toolCallRow('a'),
      { type: 'assistant', turn_reply: true, message: { content: [{ type: 'text', text: 'ok' }] } },
      { type: 'user', turn_id: 2, message: { content: 'second' } },
    ];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work', 'message', 'message']);
    expect(isActiveTurnWorkDisplayGroup(grouped, 1)).toBe(false);
  });

  it('keeps the trailing Worked group active while tools run on the current turn', () => {
    const messages = [{ type: 'user', turn_id: 1, message: { content: 'go' } }, toolCallRow('a')];
    const grouped = groupChatDisplayMessages(messages);
    expect(grouped.map((g) => g.kind)).toEqual(['message', 'work']);
    expect(isActiveTurnWorkDisplayGroup(grouped, 1)).toBe(true);
  });
});
