/**
 * MCP server manager: connects, filters and surfaces tools from N MCP servers
 * (SPEC §10.2, §10.3).
 *
 * One {@link McpManager} wrapper holds one reference per enabled server. A
 * candidate may reuse unchanged server clients from the previous wrapper;
 * reference counting keeps shared transports alive until the last generation
 * releases them. The manager also drives discovery, filtering and isolation.
 */
import { createHash } from 'node:crypto';
import type { Logger } from '../../lib/logger.js';
import { redactSensitive } from '../../lib/logger.js';
import type { Tool } from '../../core/tool-registry/types.js';
import type {
  McpServerConfig,
  StdioMcpServerConfig,
  StreamableHttpMcpServerConfig,
} from '../config/types.js';
import { resolveHeaderTemplates, resolveProcessEnvTemplates } from '../config/env-template.js';
import { createMcpTool } from './tool-adapter.js';
import { buildToolNameMap, type McpToolNameEntry } from './tool-name.js';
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
  /** Original server names and their local ToolRegistry names. */
  readonly toolNames: readonly McpToolNameEntry[];
  /** Redacted error message present only when `state === 'error'`. */
  readonly error?: string;
}

/** Read-only view returned by the manager once all connect attempts settle. */
export interface McpManagerView {
  /** Redacted, per-server statuses in stable config order. */
  readonly statuses: readonly McpServerStatus[];
  /** Opaque per-server identities used to verify safe connection reuse. */
  readonly clientIds: Readonly<Record<string, unknown>>;
  /** Ready tools (already allow/deny filtered) from all `ready` servers. */
  tools(): readonly Tool[];
  /** Closes every server, force-killing any spawned process trees. */
  close(reason?: unknown): Promise<void>;
}

/** Optional reuse source for a candidate manager. */
export interface McpManagerCreateOptions {
  readonly reuseFrom?: McpManagerView;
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
  readonly toolNames: readonly McpToolNameEntry[];
  readonly error: string | undefined;
  readonly pid: number | null;
  readonly fingerprint: string;
  readonly controller: AbortController | undefined;
  readonly identity: object | undefined;
  references: number;
}

/** Canonicalizes objects before hashing so JSON key order cannot break reuse. */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value as Readonly<Record<string, unknown>>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => [key, canonicalize(entry)] as const);
  return Object.fromEntries(entries);
}

/** Hashes config plus resolved credentials without retaining reversible values. */
function connectionFingerprint(config: McpServerConfig, env: NodeJS.ProcessEnv): string {
  const resolvedCredentials = !config.enabled
    ? {}
    : config.transport === 'stdio'
      ? resolveProcessEnvTemplates(config.env ?? {}, env)
      : resolveHeaderTemplates(config.headers ?? {}, env);
  const material = JSON.stringify(canonicalize({ config, resolvedCredentials }));
  return createHash('sha256').update(material).digest('hex');
}

/** Custom error raised when allow/deny references a non-existent tool. */
export class McpToolFilterError extends Error {
  readonly serverId: string;
  readonly missing: readonly string[];
  readonly kind: 'allowTools' | 'denyTools';

  constructor(serverId: string, kind: 'allowTools' | 'denyTools', missing: readonly string[]) {
    super(`MCP server "${serverId}" ${kind} references unknown tools: ${missing.join(', ')}`);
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
    if (missing.length > 0)
      return { error: new McpToolFilterError(serverId, 'allowTools', missing) };
  }
  if (denyTools !== undefined) {
    const missing = denyTools.filter((name) => !known.has(name));
    if (missing.length > 0)
      return { error: new McpToolFilterError(serverId, 'denyTools', missing) };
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
  const resolvedEnv = resolveProcessEnvTemplates(config.env ?? {}, dependencies.env ?? process.env);
  const resolvedConfig: StdioMcpServerConfig = {
    ...config,
    ...(Object.keys(resolvedEnv).length > 0 ? { env: resolvedEnv } : {}),
  };
  const transport = createStdioTransport({
    serverId,
    config: resolvedConfig,
    logger: dependencies.logger,
    ...(dependencies.env !== undefined ? { parentEnv: dependencies.env } : {}),
  });
  const client = new McpClient({
    transport,
    ...(config.connectTimeoutMs !== undefined ? { connectTimeoutMs: config.connectTimeoutMs } : {}),
    abortSignal,
  });
  return { client, pid: () => client.pid };
}

/** Builds the local {@link Tool} proxies for one server's kept definitions. */
function buildLocalTools(
  serverId: string,
  definitions: readonly McpToolDefinition[],
  client: McpClient,
): { readonly tools: readonly Tool[]; readonly toolNames: readonly McpToolNameEntry[] } {
  const nameMap = buildToolNameMap(serverId, definitions);
  return Object.freeze({
    tools: Object.freeze(
      definitions.map((definition) =>
        createMcpTool(serverId, definition, client.callerFor(definition.name)),
      ),
    ),
    toolNames: Object.freeze([...nameMap.values()].map((entry) => Object.freeze({ ...entry }))),
  });
}

/** Creates a ready shared-server record with one manager reference. */
function readyServer(input: {
  readonly id: string;
  readonly config: McpServerConfig;
  readonly client: McpClient;
  readonly tools: readonly Tool[];
  readonly toolNames: readonly McpToolNameEntry[];
  readonly pid: number | null;
  readonly fingerprint: string;
  readonly controller: AbortController;
}): ManagedServer {
  return {
    ...input,
    state: 'ready',
    error: undefined,
    identity: Object.freeze({}),
    references: 1,
  };
}

/** Creates an isolated error status after its failed client has been closed. */
function failedServer(
  id: string,
  config: McpServerConfig,
  fingerprint: string,
  error: unknown,
): ManagedServer {
  const message = redactMcpStatusError(
    error instanceof Error ? error.message : 'MCP server failed to connect',
  );
  return {
    id,
    config,
    state: 'error',
    client: undefined,
    tools: [],
    toolNames: [],
    error: message,
    pid: null,
    fingerprint,
    controller: undefined,
    identity: undefined,
    references: 0,
  };
}

/** Applies defense-in-depth redaction at the public MCP status boundary. */
export function redactMcpStatusError(message: string): string {
  const redacted = redactSensitive(message);
  return typeof redacted === 'string' ? redacted : 'MCP server failed';
}

/** Closes one partially connected client without exposing transport details. */
async function closeFailedClient(
  client: McpClient,
  controller: AbortController,
  pid: number | null,
): Promise<void> {
  if (pid !== null) await terminateProcessTree(pid);
  controller.abort(new Error('MCP connection failed'));
  await client.close().catch(() => undefined);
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
  fingerprint: string,
): Promise<ManagedServer> {
  const { id, config } = server;
  if (!config.enabled) {
    return {
      id,
      config,
      state: 'disabled',
      client: undefined,
      tools: [],
      toolNames: [],
      error: undefined,
      pid: null,
      fingerprint,
      controller: undefined,
      identity: undefined,
      references: 0,
    };
  }
  const controller = new AbortController();
  if (config.transport === 'stdio') {
    return connectStdio({ id, config }, dependencies, controller, fingerprint);
  }
  return connectHttp({ id, config }, dependencies, controller, fingerprint);
}

/** STDIO-specific connect path; isolates failure to one server. */
async function connectStdio(
  server: { readonly id: string; readonly config: StdioMcpServerConfig },
  dependencies: McpManagerDependencies,
  controller: AbortController,
  fingerprint: string,
): Promise<ManagedServer> {
  const { id, config } = server;
  const built = buildStdioClient(id, config, dependencies, controller.signal);
  const client = built.client;
  try {
    await client.connect();
    const discovered = await client.listTools();
    const filtered = filterMcpTools(id, discovered, config.allowTools, config.denyTools);
    if ('error' in filtered) throw filtered.error;
    const local = buildLocalTools(id, filtered.kept, client);
    return readyServer({
      id,
      config,
      client,
      tools: local.tools,
      toolNames: local.toolNames,
      pid: built.pid(),
      fingerprint,
      controller,
    });
  } catch (error) {
    // Isolate the failure: close this client only, leave siblings alone. The
    // process tree is force-killed so a half-initialized server cannot linger.
    const pid = built.pid();
    await closeFailedClient(client, controller, pid);
    if (error instanceof McpToolFilterError) throw error;
    return failedServer(id, config, fingerprint, error);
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
    ...(config.connectTimeoutMs !== undefined ? { connectTimeoutMs: config.connectTimeoutMs } : {}),
    abortSignal,
  });
}

/** Streamable HTTP connect path; isolates failure to one server (SPEC §10.4). */
async function connectHttp(
  server: { readonly id: string; readonly config: StreamableHttpMcpServerConfig },
  dependencies: McpManagerDependencies,
  controller: AbortController,
  fingerprint: string,
): Promise<ManagedServer> {
  const { id, config } = server;
  const client = buildHttpClient(id, config, dependencies, controller.signal);
  try {
    await client.connect();
    const discovered = await client.listTools();
    const filtered = filterMcpTools(id, discovered, config.allowTools, config.denyTools);
    if ('error' in filtered) throw filtered.error;
    const local = buildLocalTools(id, filtered.kept, client);
    return readyServer({
      id,
      config,
      client,
      tools: local.tools,
      toolNames: local.toolNames,
      pid: null,
      fingerprint,
      controller,
    });
  } catch (error) {
    // Isolate the failure: close this client only, leave siblings alone. There
    // is no process tree for HTTP; closing the transport is sufficient cleanup.
    await closeFailedClient(client, controller, null);
    if (error instanceof McpToolFilterError) throw error;
    return failedServer(id, config, fingerprint, error);
  }
}

/** Projects a {@link ManagedServer} into the public {@link McpServerStatus}. */
function toStatus(server: ManagedServer): McpServerStatus {
  return {
    id: server.id,
    transport: server.config.transport,
    state: server.state,
    toolCount: server.tools.length,
    toolNames: Object.freeze([...server.toolNames]),
    ...(server.error !== undefined ? { error: redactMcpStatusError(server.error) } : {}),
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
  options: McpManagerCreateOptions = {},
): Promise<McpManagerView> {
  const entries = Object.entries(configs);
  const servers: ManagedServer[] = [];
  const reusable = options.reuseFrom instanceof McpManager ? options.reuseFrom : undefined;
  try {
    for (const [id, config] of entries) {
      const fingerprint = connectionFingerprint(config, dependencies.env ?? process.env);
      const reused = reusable?.reuseServer(id, fingerprint);
      servers.push(reused ?? (await connectOne({ id, config }, dependencies, fingerprint)));
    }
  } catch (error) {
    await new McpManager(servers, dependencies.logger).close('candidate creation failed');
    throw error;
  }
  return new McpManager(servers, dependencies.logger);
}

/**
 * Concrete manager view. Holds references to connected clients; {@link close}
 * is idempotent and the final reference force-kills STDIO process trees.
 */
class McpManager implements McpManagerView {
  readonly #servers: readonly ManagedServer[];
  readonly #logger: Logger;
  #closed = false;

  constructor(servers: readonly ManagedServer[], logger: Logger) {
    this.#servers = servers;
    this.#logger = logger;
  }

  get statuses(): readonly McpServerStatus[] {
    return this.#servers.map(toStatus);
  }

  get clientIds(): Readonly<Record<string, unknown>> {
    return Object.freeze(
      Object.fromEntries(
        this.#servers.flatMap((server) =>
          server.identity === undefined ? [] : [[server.id, server.identity] as const],
        ),
      ),
    );
  }

  /** Acquires one reference to an unchanged ready server for a candidate manager. */
  reuseServer(id: string, fingerprint: string): ManagedServer | undefined {
    if (this.#closed) return undefined;
    const server = this.#servers.find(
      (entry) =>
        entry.id === id &&
        entry.fingerprint === fingerprint &&
        entry.state === 'ready' &&
        entry.client !== undefined,
    );
    if (server === undefined) return undefined;
    server.references += 1;
    return server;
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
    await Promise.all(this.#servers.map((server) => this.#closeServer(server, detail)));
  }

  /** Closes one server's client and force-kills its STDIO process tree. */
  async #closeServer(server: ManagedServer, detail: string): Promise<void> {
    if (server.client === undefined) return;
    server.references = Math.max(0, server.references - 1);
    if (server.references > 0) return;
    server.controller?.abort(new Error('MCP manager closing'));
    try {
      await server.client.close();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'close failed';
      this.#logger.warn(`MCP server "${server.id}" close error during ${detail}`, { message });
    }
    if (server.pid !== null) await terminateProcessTree(server.pid);
  }
}

export { DEFAULT_CONNECT_TIMEOUT_MS };
