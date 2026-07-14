/**
 * MCP server manager: connects, filters and surfaces tools from N MCP servers
 * (SPEC §10.2, §10.3).
 *
 * One {@link McpManager} owns one {@link McpClient} per enabled server. It
 * drives connection, `listTools`, allow/deny filtering and failure isolation,
 * and exposes an immutable {@link McpManagerView} the generation builder turns
 * into {@link Tool} entries via {@link createMcpTool}. The manager is the unit
 * of cleanup: {@link McpManagerView.close} tears every child transport down and,
 * for STDIO, force-kills the spawned process trees so no orphan survives.
 */
import type { Logger } from '../../lib/logger.js';
import type { Tool } from '../../core/tool-registry/types.js';
import type {
  McpServerConfig,
  StdioMcpServerConfig,
  StreamableHttpMcpServerConfig,
} from '../config/types.js';
import { resolveHeaderTemplates } from '../config/env-template.js';
import { createMcpTool } from './tool-adapter.js';
import { McpClient, DEFAULT_CONNECT_TIMEOUT_MS } from './client.js';
import {
  createStdioTransport,
  createStreamableHttpTransport,
  terminateProcessTree,
} from './transports.js';
import type { McpToolDefinition } from './types.js';

/** Lifecycle state of one managed MCP server (SPEC §10.2). */
export type McpServerState = 'disabled' | 'connecting' | 'ready' | 'error' | 'closing';

/**
 * Public status projection for one server (SPEC §10.2).
 *
 * Statuses are redacted and leak-free: they carry the server id, transport
 * kind, tool count and a sanitized state/error, never the command line,
 * environment, URL query, headers or full error payload.
 */
export interface McpServerStatus {
  readonly id: string;
  readonly transport: 'stdio' | 'streamable-http';
  readonly state: McpServerState;
  readonly toolCount: number;
  /** Redacted error message present only when `state === 'error'`. */
  readonly error?: string;
}

/** Read-only view returned by the manager once all connect attempts settle. */
export interface McpManagerView {
  /** Redacted, per-server statuses in stable config order. */
  readonly statuses: readonly McpServerStatus[];
  /** Ready tools (already allow/deny filtered) from all `ready` servers. */
  tools(): readonly Tool[];
  /** Closes every server, force-killing any spawned process trees. */
  close(reason?: unknown): Promise<void>;
}

/** Dependencies injected into the manager (keeps it testable & SDK-light). */
export interface McpManagerDependencies {
  readonly logger: Logger;
  /** Parent environment override (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
}

/** Internal per-server bookkeeping. */
interface ManagedServer {
  readonly id: string;
  readonly config: McpServerConfig;
  readonly state: McpServerState;
  readonly client: McpClient | undefined;
  readonly tools: readonly Tool[];
  readonly error: string | undefined;
  readonly pid: number | null;
}

/** Custom error raised when allow/deny references a non-existent tool. */
export class McpToolFilterError extends Error {
  readonly serverId: string;
  readonly missing: readonly string[];
  readonly kind: 'allowTools' | 'denyTools';

  constructor(serverId: string, kind: 'allowTools' | 'denyTools', missing: readonly string[]) {
    super(
      `MCP server "${serverId}" ${kind} references unknown tools: ${missing.join(', ')}`,
    );
    this.name = 'McpToolFilterError';
    this.serverId = serverId;
    this.missing = missing;
    this.kind = kind;
  }
}

/**
 * Applies allow/deny filtering to discovered tools (SPEC §10.3).
 *
 * - No `allowTools` configured: keep every discovered tool.
 * - `allowTools` configured: keep only the allow-listed tools.
 * - `denyTools` always wins: remove matching tools even if allow-listed.
 * - Any allow/deny entry that names a tool the server did not report is a
 *   hard failure (returns the missing set) so typos never silently widen access.
 *
 * @returns `{ kept }` on success, or `{ missing }` when a filter references an
 * unknown tool.
 */
export function filterMcpTools(
  serverId: string,
  discovered: readonly McpToolDefinition[],
  allowTools: readonly string[] | undefined,
  denyTools: readonly string[] | undefined,
): { readonly kept: readonly McpToolDefinition[] } | { readonly error: McpToolFilterError } {
  const known = new Set(discovered.map((tool) => tool.name));

  if (allowTools !== undefined) {
    const missing = allowTools.filter((name) => !known.has(name));
    if (missing.length > 0) return { error: new McpToolFilterError(serverId, 'allowTools', missing) };
  }
  if (denyTools !== undefined) {
    const missing = denyTools.filter((name) => !known.has(name));
    if (missing.length > 0) return { error: new McpToolFilterError(serverId, 'denyTools', missing) };
  }

  const allowSet = allowTools !== undefined ? new Set(allowTools) : undefined;
  const denySet = denyTools !== undefined ? new Set(denyTools) : undefined;
  const kept = discovered.filter((tool) => {
    if (denySet?.has(tool.name)) return false; // deny wins last
    if (allowSet !== undefined && !allowSet.has(tool.name)) return false;
    return true;
  });
  return { kept };
}

/** Builds the {@link McpClient} for one STDIO server config. */
function buildStdioClient(
  serverId: string,
  config: StdioMcpServerConfig,
  dependencies: McpManagerDependencies,
  abortSignal: AbortSignal,
): { readonly client: McpClient; readonly pid: () => number | null } {
  const transport = createStdioTransport({
    serverId,
    config,
    logger: dependencies.logger,
    ...(dependencies.env !== undefined ? { parentEnv: dependencies.env } : {}),
  });
  const client = new McpClient({
    transport,
    ...(config.connectTimeoutMs !== undefined
      ? { connectTimeoutMs: config.connectTimeoutMs }
      : {}),
    abortSignal,
  });
  return { client, pid: () => client.pid };
}

/** Builds the local {@link Tool} proxies for one server's kept definitions. */
function buildLocalTools(
  serverId: string,
  definitions: readonly McpToolDefinition[],
  client: McpClient,
): readonly Tool[] {
  return definitions.map((definition) =>
    createMcpTool(serverId, definition, client.callerFor(definition.name)),
  );
}

/**
 * Connects one server, records its outcome and never throws (SPEC §10.3).
 *
 * A first-connect failure moves this server to `error` but must not affect
 * siblings; the caller continues to the next server regardless of the return.
 * STDIO is handled by {@link connectStdio}; Streamable HTTP by {@link connectHttp}.
 */
async function connectOne(
  server: { readonly id: string; readonly config: McpServerConfig },
  dependencies: McpManagerDependencies,
  abortSignal: AbortSignal,
): Promise<ManagedServer> {
  const { id, config } = server;
  if (!config.enabled) {
    return { id, config, state: 'disabled', client: undefined, tools: [], error: undefined, pid: null };
  }
  if (config.transport === 'stdio') {
    return connectStdio({ id, config }, dependencies, abortSignal);
  }
  return connectHttp({ id, config }, dependencies, abortSignal);
}

/** STDIO-specific connect path; isolates failure to one server. */
async function connectStdio(
  server: { readonly id: string; readonly config: StdioMcpServerConfig },
  dependencies: McpManagerDependencies,
  abortSignal: AbortSignal,
): Promise<ManagedServer> {
  const { id, config } = server;
  const built = buildStdioClient(id, config, dependencies, abortSignal);
  const client = built.client;
  try {
    await client.connect();
    const discovered = await client.listTools();
    const filtered = filterMcpTools(id, discovered, config.allowTools, config.denyTools);
    if ('error' in filtered) throw filtered.error;
    const tools = buildLocalTools(id, filtered.kept, client);
    return { id, config, state: 'ready', client, tools, error: undefined, pid: built.pid() };
  } catch (error) {
    // Isolate the failure: close this client only, leave siblings alone. The
    // process tree is force-killed so a half-initialized server cannot linger.
    const pid = built.pid();
    if (pid !== null) terminateProcessTree(pid);
    await client.close().catch(() => undefined);
    const message = error instanceof Error ? error.message : 'MCP server failed to connect';
    return { id, config, state: 'error', client: undefined, tools: [], error: message, pid: null };
  }
}

/** Builds the {@link McpClient} for one Streamable HTTP server config. */
function buildHttpClient(
  serverId: string,
  config: StreamableHttpMcpServerConfig,
  dependencies: McpManagerDependencies,
  abortSignal: AbortSignal,
): McpClient {
  // Expand header templates here, at the transport boundary. The resolved
  // values are secret: they are passed only to the transport and never stored
  // on the status, the managed server record or any error (SPEC §6.4, §13).
  const resolvedHeaders = resolveHeaderTemplates(
    config.headers ?? {},
    dependencies.env ?? process.env,
  );
  const transport = createStreamableHttpTransport({
    serverId,
    config,
    resolvedHeaders,
  });
  return new McpClient({
    transport,
    ...(config.connectTimeoutMs !== undefined
      ? { connectTimeoutMs: config.connectTimeoutMs }
      : {}),
    abortSignal,
  });
}

/** Streamable HTTP connect path; isolates failure to one server (SPEC §10.4). */
async function connectHttp(
  server: { readonly id: string; readonly config: StreamableHttpMcpServerConfig },
  dependencies: McpManagerDependencies,
  abortSignal: AbortSignal,
): Promise<ManagedServer> {
  const { id, config } = server;
  const client = buildHttpClient(id, config, dependencies, abortSignal);
  try {
    await client.connect();
    const discovered = await client.listTools();
    const filtered = filterMcpTools(id, discovered, config.allowTools, config.denyTools);
    if ('error' in filtered) throw filtered.error;
    const tools = buildLocalTools(id, filtered.kept, client);
    return { id, config, state: 'ready', client, tools, error: undefined, pid: null };
  } catch (error) {
    // Isolate the failure: close this client only, leave siblings alone. There
    // is no process tree for HTTP; closing the transport is sufficient cleanup.
    await client.close().catch(() => undefined);
    const message = error instanceof Error ? error.message : 'MCP server failed to connect';
    return { id, config, state: 'error', client: undefined, tools: [], error: message, pid: null };
  }
}

/** Projects a {@link ManagedServer} into the public {@link McpServerStatus}. */
function toStatus(server: ManagedServer): McpServerStatus {
  return {
    id: server.id,
    transport: server.config.transport,
    state: server.state,
    toolCount: server.tools.length,
    ...(server.error !== undefined ? { error: server.error } : {}),
  };
}

/**
 * Creates and connects an MCP manager for the given server configurations
 * (SPEC §10.3).
 *
 * Connections run sequentially in stable config order. Each server's first
 * connect failure is captured as an `error` status; it never propagates, so
 * one broken server cannot prevent the rest from coming up. Disabled servers
 * are reported as `disabled` and skipped entirely.
 */
export async function createMcpManager(
  configs: Readonly<Record<string, McpServerConfig>>,
  dependencies: McpManagerDependencies,
): Promise<McpManagerView> {
  const controller = new AbortController();
  const entries = Object.entries(configs);
  const servers: ManagedServer[] = [];
  for (const entry of entries) {
    const [id, config] = entry;
    servers.push(await connectOne({ id, config }, dependencies, controller.signal));
  }
  return new McpManager(servers, controller, dependencies.logger);
}

/**
 * Concrete manager view. Holds the connected clients and the shared shutdown
 * controller; {@link close} is idempotent and force-kills STDIO process trees.
 */
class McpManager implements McpManagerView {
  readonly #servers: readonly ManagedServer[];
  readonly #controller: AbortController;
  readonly #logger: Logger;
  #closed = false;

  constructor(servers: readonly ManagedServer[], controller: AbortController, logger: Logger) {
    this.#servers = servers;
    this.#controller = controller;
    this.#logger = logger;
  }

  get statuses(): readonly McpServerStatus[] {
    return this.#servers.map(toStatus);
  }

  tools(): readonly Tool[] {
    const all: Tool[] = [];
    for (const server of this.#servers) {
      if (server.state === 'ready') all.push(...server.tools);
    }
    return all;
  }

  async close(reason?: unknown): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const detail = reason instanceof Error ? reason.message : 'shutdown';
    this.#controller.abort(reason ?? new Error('MCP manager closing'));
    await Promise.all(
      this.#servers.map((server) => this.#closeServer(server, detail)),
    );
  }

  /** Closes one server's client and force-kills its STDIO process tree. */
  async #closeServer(server: ManagedServer, detail: string): Promise<void> {
    if (server.client !== undefined) {
      try {
        await server.client.close();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'close failed';
        this.#logger.warn(`MCP server "${server.id}" close error during ${detail}`, { message });
      }
    }
    if (server.pid !== null) terminateProcessTree(server.pid);
  }
}

export { DEFAULT_CONNECT_TIMEOUT_MS };
