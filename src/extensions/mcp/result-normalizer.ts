import { redactSensitive } from '../../lib/logger.js';
import type { JsonValue, ToolResult } from '../../core/types.js';
import { truncateResult } from '../../tools/_utils.js';
import type {
  McpBinaryMetadata,
  McpCallResult,
  McpContentBlock,
  McpResourceMetadata,
  NormalizedSegment,
} from './types.js';

/** Maximum rendered size of a normalized MCP tool result (SPEC §10.6). */
const MAX_NORMALIZED_RESULT_BYTES = 50 * 1024;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Decoded byte length of a base64 string, tolerating padding/url-safe variants. */
function decodedBase64Bytes(data: string): number {
  const cleaned = data.replace(/[^A-Za-z0-9+/=]/gu, '');
  if (cleaned.length === 0) return 0;
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  return Math.floor((cleaned.length * 3) / 4) - padding;
}

/** Projects a binary content block to its bounded metadata (no `data`). */
function binaryMetadata(
  block: Extract<McpContentBlock, { readonly type: 'image' | 'audio' }>,
): McpBinaryMetadata {
  return {
    type: block.type,
    mimeType: block.mimeType,
    bytes: decodedBase64Bytes(block.data),
  };
}

/** Projects a `resource_link` block to URI/name/MIME metadata only. */
function resourceLinkMetadata(
  block: Extract<McpContentBlock, { readonly type: 'resource_link' }>,
): McpResourceMetadata {
  return {
    type: 'resource',
    uri: block.uri,
    ...(block.name !== undefined ? { name: block.name } : {}),
    ...(block.mimeType !== undefined ? { mimeType: block.mimeType } : {}),
    ...(block.description !== undefined ? { description: block.description } : {}),
  };
}

/** Projects an embedded resource block to URI/MIME metadata (no body). */
function embeddedResourceMetadata(
  block: Extract<McpContentBlock, { readonly type: 'resource' }>,
): McpResourceMetadata {
  const resource = block.resource;
  const metadata: McpResourceMetadata = {
    type: 'resource',
    uri: resource.uri,
    ...(resource.mimeType !== undefined ? { mimeType: resource.mimeType } : {}),
  };
  return metadata;
}

/** Converts one MCP content block to a normalized segment. */
function toSegment(block: McpContentBlock): NormalizedSegment | undefined {
  switch (block.type) {
    case 'text':
      return { kind: 'text', text: block.text };
    case 'image':
    case 'audio':
      return { kind: 'binary', metadata: binaryMetadata(block) };
    case 'resource_link':
      return { kind: 'resource', metadata: resourceLinkMetadata(block) };
    case 'resource':
      return { kind: 'resource', metadata: embeddedResourceMetadata(block) };
    default:
      // Unknown future block types are ignored rather than dropped silently:
      // callers see an empty segment list and the bounded marker stays honest.
      return undefined;
  }
}

/** Renders a single normalized segment as a compact, secret-free string. */
function renderSegment(segment: NormalizedSegment): string {
  switch (segment.kind) {
    case 'text':
      return segment.text;
    case 'binary': {
      const meta = segment.metadata;
      return `[${meta.type} ${meta.mimeType} ${meta.bytes} bytes]`;
    }
    case 'resource': {
      const meta = segment.metadata;
      const name = meta.name !== undefined ? ` name=${meta.name}` : '';
      const mime = meta.mimeType !== undefined ? ` ${meta.mimeType}` : '';
      const description = meta.description !== undefined ? ` description=${meta.description}` : '';
      return `[resource uri=${meta.uri}${name}${mime}${description}]`;
    }
  }
}

/** Joins segments with single newlines, dropping empty text fragments. */
function joinSegments(segments: readonly NormalizedSegment[]): string {
  const lines = segments.map(renderSegment);
  return lines.join('\n');
}

/**
 * Builds the structuredContent metadata projection when present and record-like.
 *
 * The structured payload originates from the server's JSON response, so it is
 * structurally JSON-compatible; we clone it so later mutation of caller-owned
 * state cannot reach the immutable {@link ToolResult}.
 */
function structuredMetadata(
  source: McpCallResult,
): Readonly<Record<string, JsonValue>> | undefined {
  if (source.structuredContent === undefined) return undefined;
  if (!isRecord(source.structuredContent)) return undefined;
  return { structuredContent: structuredClone(source.structuredContent) as JsonValue };
}

/** Builds a ToolResult from the joined text, the error flag and optional metadata. */
function toToolResult(
  content: string,
  isError: boolean,
  recoverable: boolean,
  metadata: Readonly<Record<string, JsonValue>> | undefined,
): ToolResult {
  const truncated = truncateResult(content, MAX_NORMALIZED_RESULT_BYTES);
  return {
    content: truncated,
    is_error: isError,
    is_recoverable: recoverable,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

/**
 * Normalizes an MCP `CallToolResult` into the shared {@link ToolResult} shape
 * (SPEC §10.6).
 *
 * Text content is preserved; image/audio blocks collapse to type/MIME/size
 * metadata (the base64 payload never enters the context); resource and
 * resource-link blocks collapse to URI/name/MIME metadata. The total rendered
 * output is bounded by a head/tail truncation strategy, and the server-side
 * `isError` flag maps to a non-recoverable tool error.
 */
export function normalizeMcpResult(source: McpCallResult | Error): ToolResult {
  if (source instanceof Error) {
    // Transport/protocol/timeout failures: recoverable by default, redacted so
    // headers, expanded env values and response bodies never leak.
    const message = String(redactSensitive(source.message));
    return toToolResult(message, true, true, undefined);
  }
  const segments = source.content
    .map(toSegment)
    .filter((segment): segment is NormalizedSegment => segment !== undefined);
  const content = joinSegments(segments);
  const isError = source.isError === true;
  // A server-reported result (success or semantic isError) is never an
  // automatic-retry target: the LLM must change its request rather than blindly
  // retry. Only transport/protocol failures (the Error branch above) are
  // recoverable.
  return toToolResult(content, isError, false, structuredMetadata(source));
}
