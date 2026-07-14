/**
 * Thin lifecycle wrapper around the SDK {@link Client} (SPEC §10.1, §10.3).
 *
 * The manager owns one {@link McpClient} per configured server. This class is
 * the only place that imports the SDK `Client`; it exposes a SDK-independent
 * surface (`listTools` / `callTool` / `close`) so {@link manager.ts} and the
 * tool adapter stay free of SDK types. Connection timeouts, AbortSignal
 * forwarding and result-shape adaptation live here.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { redactSensitive } from '../../lib/logger.js';
import type { McpCallResult, McpToolDefinition } from './types.js';

/** Default initialization/`listTools` deadline (SPEC §10.3). */
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/** Shape of a raw `tools/list` entry returned by the SDK client. */
interface SdkListedTool {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

/**
 * Wraps a connection or protocol error with a redacted, leak-free message.
 *
 * Transport/protocol failures must not embed the full response body, headers
 * or environment values (SPEC §13). The SDK's `StreamableHTTPError` stuffs the
 * raw response body into `message` (e.g. `Error POSTing to endpoint: {...}`),
 * so before credential redaction we collapse any HTTP-status error down to its
 * status code and a generic reason, discarding the body entirely. Other errors
 * are routed through credential redaction and stripped of non-Error properties.
 */
export function redactedMcpError(error: unknown): Error {
  if (error instanceof Error) {
    const message = redactedErrorMessage(error);
    const safe = new Error(message);
    safe.name = error.name;
    safe.cause = undefined;
    return safe;
  }
  return new Error('MCP client failed');
}

/**
 * Builds a leak-free message for one error.
 *
 * HTTP-status errors (detected structurally via a numeric `code`) collapse to
 * `HTTP <status>` so the response body never surfaces; everything else is only
 * credential-redacted. The SDK never puts secrets in `code`, so this path keeps
 * both the body and any headers out of logs, statuses and tool results.
 */
function redactedErrorMessage(error: Error): string {
  const code = (error as { readonly code?: unknown }).code;
  if (typeof code === 'number') {
    return `MCP HTTP request failed (status ${code})`;
  }
  return String(redactSensitive(error.message));
}

/**
 * Adapts the SDK `listTools` result to the local {@link McpToolDefinition}
 * shape, ignoring server annotations (M2 never changes permission based on
 * them — SPEC §10.3).
 */
function toToolDefinition(tool: SdkListedTool): McpToolDefinition {
  return {
    name: tool.name,
    inputSchema: tool.inputSchema,
    ...(tool.description !== undefined ? { description: tool.description } : {}),
  };
}

/** Dependencies needed to construct a connected MCP client. */
export interface McpClientOptions {
  /** Transport returned by the transport factory. */
  readonly transport: Transport;
  /** Per-server initialization + first request deadline. */
  readonly connectTimeoutMs?: number;
  /** Optional signal aborted during shutdown to short-circuit pending work. */
  readonly abortSignal?: AbortSignal;
}

/**
 * Connected MCP client wrapper.
 *
 * The wrapper intentionally does **not** create the {@link Client} in its
 * constructor: construction is split so {@link connect} can own the full
 * timeout/abort contract for the initialization handshake. After a successful
 * connect, {@link listTools}, {@link callTool} and {@link close} are usable
 * until {@link close} resolves.
 */
export class McpClient {
  readonly #client = new Client(
    { name: 'contextweft-mcp', version: '1.0.0' },
    { capabilities: {} },
  );
  readonly #transport: Transport;
  readonly #connectTimeoutMs: number;
  readonly #abortSignal: AbortSignal | undefined;
  #closed = false;

  constructor(options: McpClientOptions) {
    this.#transport = options.transport;
    this.#connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.#abortSignal = options.abortSignal;
  }

  /** Returns the underlying transport's pid, when available (STDIO only). */
  get pid(): number | null {
    const transport = this.#transport as { readonly pid?: number | null };
    const pid = transport?.pid;
    return typeof pid === 'number' ? pid : null;
  }

  /**
   * Performs the MCP initialization handshake over the configured transport.
   *
   * The handshake honors {@link McpClientOptions.connectTimeoutMs} and the
   * shutdown AbortSignal so a hung server cannot stall generation assembly.
   */
  async connect(): Promise<void> {
    try {
      await this.#client.connect(this.#transport, this.#requestOptions());
    } catch (error) {
      throw redactedMcpError(error);
    }
  }

  /** Lists the server tools, returning local {@link McpToolDefinition}s. */
  async listTools(): Promise<readonly McpToolDefinition[]> {
    try {
      const result = await this.#client.listTools(undefined, this.#requestOptions());
      return result.tools.map(toToolDefinition);
    } catch (error) {
      throw redactedMcpError(error);
    }
  }

  /**
   * Invokes `tools/call` for one tool and adapts the SDK result to
   * {@link McpCallResult}.
   *
   * The caller-supplied {@link AbortSignal} is the ToolRegistry timeout/cancel
   * signal and is forwarded verbatim (SPEC §10.6). The result shape is cast to
   * the local union because the SDK's literal unions are structurally
   * compatible with {@link McpCallResult}.
   */
  async callTool(toolName: string, input: unknown, signal: AbortSignal): Promise<McpCallResult> {
    try {
      const result = await this.#client.callTool(
        { name: toolName, arguments: input as Record<string, unknown> },
        undefined,
        { signal },
      );
      return result as unknown as McpCallResult;
    } catch (error) {
      throw redactedMcpError(error);
    }
  }

  /**
   * Builds a per-tool {@link McpToolCaller} bound to one tool name.
   *
   * The manager constructs one caller per discovered tool so the
   * {@link createMcpTool} adapter never has to thread the tool name through the
   * ToolRegistry input. Each closure captures its own tool name so concurrent
   * calls cannot race on shared state.
   */
  callerFor(toolName: string): (input: unknown, signal: AbortSignal) => Promise<McpCallResult> {
    return (input, signal) => this.callTool(toolName, input, signal);
  }

  /** Closes the client and transport, idempotent. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.#client.close();
    } catch {
      /* best-effort teardown; transport may already be gone */
    }
  }

  /** Builds RequestOptions carrying the connect deadline and shutdown signal. */
  #requestOptions(): { readonly timeout: number; readonly signal?: AbortSignal } {
    const options: { timeout: number; signal?: AbortSignal } = { timeout: this.#connectTimeoutMs };
    if (this.#abortSignal !== undefined) options.signal = this.#abortSignal;
    return options;
  }
}
