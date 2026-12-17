import { describe, expect, it } from 'vitest';
import {
  acpPermissionDeniesFilesystem,
  acpProcessArgs,
  selectAcpPermissionOption,
} from '../acp-client.ts';

describe('ACP filesystem permission policy', () => {
  it('keeps skip-permissions for repo sessions', () => {
    expect(acpProcessArgs({ filesystemAccess: true })).toContain('--dangerously-skip-permissions');
  });

  it('asks for permission on global sessions unless args are explicit', () => {
    expect(acpProcessArgs({ filesystemAccess: false })).not.toContain(
      '--dangerously-skip-permissions'
    );
    expect(acpProcessArgs({ filesystemAccess: false, args: ['acp', '--custom'] })).toEqual([
      'acp',
      '--custom',
    ]);
  });

  it('rejects write and shell calls and allows read-only, fetch, and session tools', () => {
    expect(acpPermissionDeniesFilesystem({ kind: 'read' }, false)).toBe(false);
    expect(acpPermissionDeniesFilesystem({ kind: 'search' }, false)).toBe(false);
    expect(acpPermissionDeniesFilesystem({ kind: 'fetch' }, false)).toBe(false);
    expect(acpPermissionDeniesFilesystem({ kind: 'edit' }, false)).toBe(true);
    expect(acpPermissionDeniesFilesystem({ kind: 'delete' }, false)).toBe(true);
    expect(acpPermissionDeniesFilesystem({ kind: 'execute', title: 'ls' }, false)).toBe(true);
    expect(acpPermissionDeniesFilesystem({ title: 'Read src/app.js' }, false)).toBe(false);
    expect(acpPermissionDeniesFilesystem({ title: 'Write src/app.js' }, false)).toBe(true);
    expect(acpPermissionDeniesFilesystem({ kind: 'other', title: 'CreateSession' }, false)).toBe(
      false
    );
    expect(acpPermissionDeniesFilesystem({ kind: 'other', title: 'SearchSessions' }, false)).toBe(
      false
    );
    expect(acpPermissionDeniesFilesystem({ kind: 'execute' }, true)).toBe(false);
    expect(acpPermissionDeniesFilesystem(undefined, false)).toBe(true);
  });

  it('allows MCP tool calls (including call_mcp_tool) on global sessions', () => {
    expect(acpPermissionDeniesFilesystem({ name: 'call_mcp_tool' }, false)).toBe(false);
    expect(
      acpPermissionDeniesFilesystem({ name: 'call_mcp_tool', title: 'Search Sessions' }, false)
    ).toBe(false);
    expect(acpPermissionDeniesFilesystem({ toolCallId: 'call_mcp_tool_123' }, false)).toBe(false);
    expect(
      acpPermissionDeniesFilesystem(
        { rawInput: { ServerName: 'baguette', ToolName: 'SearchSessions', Arguments: {} } },
        false
      )
    ).toBe(false);
    expect(acpPermissionDeniesFilesystem({ name: 'mcp__baguette__SearchSessions' }, false)).toBe(
      false
    );
    expect(acpPermissionDeniesFilesystem({ name: 'mcp_baguette_SearchSessions' }, false)).toBe(
      false
    );
    expect(
      acpPermissionDeniesFilesystem(
        {
          toolCallId: 'call_5704818569290518037',
          kind: 'execute',
          status: 'pending',
          title: 'MCP Tool ListMissingModelPrices',
          name: 'call_mcp_tool',
          rawInput: { Arguments: {}, ServerName: 'baguette', ToolName: 'ListMissingModelPrices' },
        },
        false
      )
    ).toBe(false);
    expect(acpPermissionDeniesFilesystem({ kind: 'edit', name: 'write_file' }, false)).toBe(true);
  });

  it('selects reject when filesystem access is denied', () => {
    const options = [
      { optionId: 'allow', kind: 'allow_always', name: 'Allow' },
      { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
    ];
    expect(selectAcpPermissionOption(options, { denyFilesystem: true })?.optionId).toBe('reject');
    expect(selectAcpPermissionOption(options)?.optionId).toBe('allow');
    expect(
      selectAcpPermissionOption([{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }], {
        denyFilesystem: true,
      })
    ).toBeNull();
  });
});
