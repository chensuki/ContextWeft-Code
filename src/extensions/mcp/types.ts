/**
 * SDK-independent type definitions for the MCP subsystem (SPEC §10).
 *
 * Task 11 only adapts the *shape* of the Model Context Protocol: tool
 * discovery, naming, schema validation and result normalization. The real
 * `@modelcontextprotocol/sdk` Client is wired up in Task 12; the types here
 * intentionally mirror the protocol's wire format so the adapter/normalizer can
 * be tested against plain objects without importing the SDK. Keeping the SDK out
 * of this module also preserves the Agent Loop / ToolRegistry boundary: nothing
 * under `src/core` ever imports the MCP SDK.
 */

/**
 * JSON Schema object exposed by an MCP server in a `tools/list` entry.
 *
 * The MCP spec constrains the root to `type: "object"`; properties and
 * required fields are server-defined. We keep the shape loose (a record) so
 * the AJV 2020-12 adapter receives the schema exactly as the server emitted it.
 */
export type McpJsonSchema = Readonly<Record<string, unknown>>;

/**
 * A tool definition reported by an MCP server (SPEC §10.3).
 *
 * This mirrors the protocol `Tool` shape but only carries the fields the local
 * adapter consumes. Annotations are intentionally excluded: M2 never changes
 * permission decisions based on them (SPEC §10.3).
 */
export interface McpToolDefinition {
  /** Original tool name as reported by the server (pre-namespace). */
  readonly name: string;
  /** Human-readable description; forwarded to the LLM tool schema. */
  readonly description?: string;
  /** JSON Schema (2020-12) describing the tool input parameters. */
  readonly inputSchema: McpJsonSchema;
}

/**
 * Metadata for a binary content block after normalization (SPEC §10.6).
 *
 * Base64 `data` is deliberately absent: binary payloads never enter the LLM
 * context. Only the type, MIME and approximate size are surfaced.
 */
export interface McpBinaryMetadata {
  readonly type: 'image' | 'audio';
  readonly mimeType: string;
  /** Decoded byte length of the original base64 payload. */
  readonly bytes: number;
}

/**
 * Metadata for a resource reference after normalization (SPEC §10.6).
 *
 * Both `resource_link` and embedded `resource` blocks collapse to this shape:
 * only the URI, optional name, MIME, and resource-link description are retained.
 * Text/blob bodies are never read into the projection.
 */
export interface McpResourceMetadata {
  readonly type: 'resource';
  readonly uri: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly description?: string;
}

/**
 * Union of MCP content blocks the normalizer accepts.
 *
 * The shapes mirror the protocol content types (text/image/audio/resource_link/
 * resource) but are declared locally so tests can construct them from plain
 * objects. Unknown extra fields are tolerated and ignored.
 */
export type McpContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string }
  | { readonly type: 'audio'; readonly data: string; readonly mimeType: string }
  | {
      readonly type: 'resource_link';
      readonly uri: string;
      readonly name: string;
      readonly mimeType?: string;
      readonly description?: string;
    }
  | {
      readonly type: 'resource';
      readonly resource:
        | { readonly uri: string; readonly mimeType?: string; readonly text: string }
        | { readonly uri: string; readonly mimeType?: string; readonly blob: string };
    };

/**
 * Result of invoking a tool through an MCP Client (`tools/call`).
 *
 * Mirrors the protocol `CallToolResult`. `content` defaults to an empty array;
 * `isError` and `structuredContent` are optional per spec.
 */
export interface McpCallResult {
  /** Ordered content blocks returned by the server. */
  readonly content: readonly McpContentBlock[];
  /** Server-side semantic error flag (SPEC §10.6). */
  readonly isError?: boolean;
  /** Stable structured payload; preserved verbatim as result metadata. */
  readonly structuredContent?: Readonly<Record<string, unknown>>;
}

/**
 * Injected caller that performs the actual `tools/call` round-trip.
 *
 * Task 12 wires this to the real SDK Client; Task 11 only depends on the
 * contract so the adapter is unit-testable without a live server. The signal
 * is the ToolRegistry AbortSignal (timeout/cancel) and must be propagated to
 * the underlying transport.
 */
export type McpToolCaller = (input: unknown, signal: AbortSignal) => Promise<McpCallResult>;

/**
 * Normalized projections emitted by the result normalizer (SPEC §10.6).
 *
 * These are intermediate shapes the normalizer builds before joining text;
 * exposing them keeps the normalizer functions small and testable in isolation.
 */
export type NormalizedSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'binary'; readonly metadata: McpBinaryMetadata }
  | { readonly kind: 'resource'; readonly metadata: McpResourceMetadata };
