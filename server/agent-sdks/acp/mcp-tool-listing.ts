import { z } from 'zod';
import type { ZodRawShapeCompat } from '@modelcontextprotocol/sdk/server/zod-compat.js';

/**
 * Antigravity's MCP client drops individual tools once `tools/list` is large.
 * With the full Baguette builder catalog (~79KB), every tool whose JSON object
 * is 2048 bytes or larger is omitted (RunTask at 2088 was dropped; CreateLoop
 * at 2018 was kept). The same tools register when the catalog is small.
 * Stay under both limits so a growing description cannot drop a tool again.
 */
export const ACP_MAX_TOOL_JSON_BYTES = 2047;
/** Stay under Antigravity's ~64KB tools/list body, including JSON-RPC and SSE framing. */
export const ACP_MAX_TOOL_LIST_JSON_BYTES = 60 * 1024;

const SAFE_INTEGER_MIN = -9007199254740991;
const SAFE_INTEGER_MAX = 9007199254740991;
const MIN_TOOL_DESCRIPTION = 80;
const MIN_PROPERTY_DESCRIPTION = 32;

export type AcpListedTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export function acpToolJsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function emptyInputSchema(): Record<string, unknown> {
  return { type: 'object', properties: {} };
}

export function zodShapeToInputSchema(
  shape: ZodRawShapeCompat | undefined
): Record<string, unknown> {
  if (!shape || Object.keys(shape).length === 0) return emptyInputSchema();
  const jsonSchema = z.toJSONSchema(z.object(shape), { target: 'draft-7' });
  return jsonSchema as Record<string, unknown>;
}

function sanitizeSchemaNode(node: unknown): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) sanitizeSchemaNode(item);
    return;
  }
  const record = node as Record<string, unknown>;
  delete record.$schema;
  if (record.minimum === SAFE_INTEGER_MIN) delete record.minimum;
  if (record.maximum === SAFE_INTEGER_MAX) delete record.maximum;
  delete record.propertyNames;
  if (typeof record.additionalProperties === 'boolean') delete record.additionalProperties;
  if (Array.isArray(record.type)) {
    const types = record.type.filter((entry) => entry !== 'null');
    if (types.length === 1) record.type = types[0];
  }
  for (const value of Object.values(record)) sanitizeSchemaNode(value);
}

function schemaDescriptionNodes(node: unknown, acc: Array<Record<string, unknown>>): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) schemaDescriptionNodes(item, acc);
    return;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.description === 'string') acc.push(record);
  for (const value of Object.values(record)) schemaDescriptionNodes(value, acc);
}

function shrinkDescription(text: string, minLength: number): string | null {
  if (text.length <= minLength) return null;
  const sentence = text.lastIndexOf('. ');
  if (sentence >= minLength) return text.slice(0, sentence + 1);
  const nextLength = Math.max(minLength, text.length - 80);
  const sliced = text.slice(0, nextLength).trimEnd();
  if (sliced.length >= text.length) return null;
  if (sliced.endsWith('…')) return sliced;
  return `${sliced}…`;
}

function shrinkListedTool(tool: AcpListedTool): boolean {
  const nodes: Array<Record<string, unknown>> = [];
  schemaDescriptionNodes(tool.inputSchema, nodes);
  // Field descriptions are the usual reason a tool crosses the per-tool cap.
  // Trim those before the tool summary, which carries the calling rules.
  let longestField: Record<string, unknown> | null = null;
  for (const node of nodes) {
    const description = node.description;
    if (typeof description !== 'string' || description.length <= 80) continue;
    const longestDescription = longestField?.description;
    if (
      !longestField ||
      typeof longestDescription !== 'string' ||
      description.length > longestDescription.length
    ) {
      longestField = node;
    }
  }
  if (longestField && typeof longestField.description === 'string') {
    const next = shrinkDescription(longestField.description, 80);
    if (next && next !== longestField.description) {
      longestField.description = next;
      return true;
    }
  }
  const nextToolDescription = shrinkDescription(tool.description, MIN_TOOL_DESCRIPTION);
  if (nextToolDescription && nextToolDescription !== tool.description) {
    tool.description = nextToolDescription;
    return true;
  }
  for (const node of nodes) {
    if (typeof node.description !== 'string') continue;
    const next = shrinkDescription(node.description, MIN_PROPERTY_DESCRIPTION);
    if (next && next !== node.description) {
      node.description = next;
      return true;
    }
  }
  const fallback = shrinkDescription(tool.description, 40);
  if (fallback && fallback !== tool.description) {
    tool.description = fallback;
    return true;
  }
  return false;
}

function fitToolToByteLimit(tool: AcpListedTool, maxBytes: number): void {
  let guard = 0;
  while (acpToolJsonByteLength(tool) > maxBytes && guard < 200) {
    if (!shrinkListedTool(tool)) return;
    guard += 1;
  }
}

/**
 * JSON schemas advertised on `tools/list`. Call handling still uses the original
 * Zod shapes; this only changes what Antigravity is willing to register.
 */
export function buildAcpToolListings(
  tools: Array<{ name: string; description?: string; schema?: ZodRawShapeCompat }>
): AcpListedTool[] {
  const listings = tools.map((tool) => {
    const inputSchema = zodShapeToInputSchema(tool.schema);
    sanitizeSchemaNode(inputSchema);
    return {
      name: tool.name,
      description: tool.description ?? '',
      inputSchema,
    };
  });

  for (const listing of listings) {
    fitToolToByteLimit(listing, ACP_MAX_TOOL_JSON_BYTES);
  }

  let guard = 0;
  while (acpToolJsonByteLength({ tools: listings }) > ACP_MAX_TOOL_LIST_JSON_BYTES && guard < 800) {
    const ordered = [...listings].sort(
      (a, b) => acpToolJsonByteLength(b) - acpToolJsonByteLength(a)
    );
    let shrunk = false;
    for (const listing of ordered) {
      if (shrinkListedTool(listing)) {
        shrunk = true;
        break;
      }
    }
    if (!shrunk) return listings;
    guard += 1;
  }

  return listings;
}
