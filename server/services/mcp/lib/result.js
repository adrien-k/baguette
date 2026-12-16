import { ok, fail } from '../../baguette-mcp-tool-result.js';

export { ok, fail };

export const MCP_CLIENT_READ_ONLY_ERROR =
  'This MCP client is read-only and cannot run write tools.';

export function mcpReadOnlyBlocked(ctx) {
  if (!ctx?.readOnly) return null;
  return fail(MCP_CLIENT_READ_ONLY_ERROR);
}
