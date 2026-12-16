import { describe, it, expect } from 'vitest';
import {
  flattenMcpToolArgs,
  peelGenericToolArgs,
  questionsFromMcpToolArgs,
  unwrapMcpMetaToolCall,
} from '../unwrap-mcp-meta-tool.js';

describe('unwrapMcpMetaToolCall', () => {
  it('preserves RunTask args arrays on already-flattened call_mcp_tool rows', () => {
    expect(
      unwrapMcpMetaToolCall('call_mcp_tool', {
        tool: 'RunTask',
        label: 'run-e2e',
        args: ['e2e/foo.spec.js'],
      })
    ).toEqual({
      name: 'mcp__baguette__RunTask',
      args: { tool: 'RunTask', label: 'run-e2e', args: ['e2e/foo.spec.js'] },
    });
  });

  it('rewrites baguette call_mcp_tool to mcp__baguette__<Tool>', () => {
    expect(
      unwrapMcpMetaToolCall('call_mcp_tool', {
        ServerName: 'baguette',
        ToolName: 'RunTask',
        Arguments: { label: 'run-e2e', args: ['e2e/slack.spec.js'] },
      })
    ).toEqual({
      name: 'mcp__baguette__RunTask',
      args: { tool: 'RunTask', label: 'run-e2e', args: ['e2e/slack.spec.js'] },
    });
  });

  it('peels persisted generic { label, detail, input } rows', () => {
    expect(
      unwrapMcpMetaToolCall('call_mcp_tool', {
        label: 'call_mcp_tool',
        detail: null,
        input: {
          Arguments: {},
          ServerName: 'baguette',
          ToolName: 'CurrentSessionInfo',
        },
      })
    ).toEqual({
      name: 'mcp__baguette__CurrentSessionInfo',
      args: { tool: 'CurrentSessionInfo' },
    });
  });

  it('keeps RunTask label after flattening', () => {
    expect(
      unwrapMcpMetaToolCall('mcp__baguette__RunTask', {
        tool: 'RunTask',
        label: 'run-e2e',
        args: ['e2e/foo.spec.js'],
      })
    ).toEqual({
      name: 'mcp__baguette__RunTask',
      args: { tool: 'RunTask', label: 'run-e2e', args: ['e2e/foo.spec.js'] },
    });
  });

  it('treats known baguette tools without ServerName as baguette', () => {
    expect(
      unwrapMcpMetaToolCall('call_mcp_tool', {
        tool: 'GitPush',
        branch: 'main',
        reason: 'ship',
      })
    ).toEqual({
      name: 'mcp__baguette__GitPush',
      args: { tool: 'GitPush', branch: 'main', reason: 'ship' },
    });
  });

  it('leaves external MCP servers as call_mcp_tool', () => {
    expect(
      unwrapMcpMetaToolCall('call_mcp_tool', {
        ServerName: 'github',
        ToolName: 'get_issue',
        Arguments: { number: 42 },
      })
    ).toEqual({
      name: 'call_mcp_tool',
      args: { tool: 'get_issue', number: 42 },
    });
  });

  it('leaves non-meta tools unchanged', () => {
    expect(unwrapMcpMetaToolCall('Bash', { command: 'ls' })).toEqual({
      name: 'Bash',
      args: { command: 'ls' },
    });
  });

  it('flattens Codex nested arguments on mcp__baguette__GitPush', () => {
    expect(
      unwrapMcpMetaToolCall('mcp__baguette__GitPush', {
        tool: 'GitPush',
        arguments: {
          branch: 'development',
          source_branch: 'baguette/subagent/1383',
          reason: 'Push the isolated merge',
        },
      })
    ).toEqual({
      name: 'mcp__baguette__GitPush',
      args: {
        tool: 'GitPush',
        branch: 'development',
        source_branch: 'baguette/subagent/1383',
        reason: 'Push the isolated merge',
      },
    });
  });
});

describe('flattenMcpToolArgs', () => {
  it('lifts lowercase arguments onto the top level', () => {
    expect(
      flattenMcpToolArgs({
        tool: 'GitPush',
        arguments: { branch: 'development', source_branch: 'topic' },
      })
    ).toEqual({
      tool: 'GitPush',
      branch: 'development',
      source_branch: 'topic',
    });
  });

  it('leaves RunTask array args in place', () => {
    expect(
      flattenMcpToolArgs({
        tool: 'RunTask',
        label: 'run-e2e',
        args: ['e2e/foo.spec.js'],
      })
    ).toEqual({
      tool: 'RunTask',
      label: 'run-e2e',
      args: ['e2e/foo.spec.js'],
    });
  });
});

describe('peelGenericToolArgs', () => {
  it('returns nested input when ServerName lives under input', () => {
    expect(
      peelGenericToolArgs({
        input: { ServerName: 'baguette', ToolName: 'ListSkills', Arguments: {} },
      })
    ).toEqual({ ServerName: 'baguette', ToolName: 'ListSkills', Arguments: {} });
  });
});

describe('questionsFromMcpToolArgs', () => {
  const questions = [{ question: 'Proceed?', options: [{ label: 'Yes' }] }];

  it('reads top-level questions', () => {
    expect(questionsFromMcpToolArgs({ questions })).toEqual(questions);
  });

  it('lifts Codex nested arguments.questions', () => {
    expect(
      questionsFromMcpToolArgs({
        tool: 'AskUserQuestions',
        arguments: { questions },
      })
    ).toEqual(questions);
  });

  it('parses JSON-string arguments used by some ACP envelopes', () => {
    expect(
      questionsFromMcpToolArgs({
        tool: 'AskUserQuestions',
        arguments: JSON.stringify({ questions }),
      })
    ).toEqual(questions);
  });

  it('returns [] when questions are missing', () => {
    expect(questionsFromMcpToolArgs({ tool: 'AskUserQuestions', arguments: {} })).toEqual([]);
    expect(questionsFromMcpToolArgs({})).toEqual([]);
  });
});
