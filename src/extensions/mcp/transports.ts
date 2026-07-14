/**
 * MCP transport construction (SPEC §10.1).
 *
 * This module owns the only place that imports the concrete SDK transport
 * classes and `process`-spawning logic for MCP. Keeping it isolated means the
 * rest of the MCP subsystem (`client.ts` / `manager.ts`) depends on a narrow
 * factory interface and never touches `child_process` or the SDK transport
 * constructors directly — the same boundary the Bash tool establishes.
 *
 * Security invariants enforced here (SPEC §10.1, §13):
 *  - the child environment is the sanitized parent environment (credential-like
 *    names stripped) with only the explicitly-configured `env` entries layered
 *    on top;
 *  - stderr is **piped** and forwarded to the project logger in bounded form, it
 *    is never `inherit`ed (a server could otherwise write secrets to the TTY);
 *  - errors surfaced to callers are redacted and never embed the full command
 *    line, environment values or transport payloads.
 */
import { spawn } from 'node:child_process';
import process from 'node:process';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Logger } from '../../lib/logger.js';
import { redactSensitive } from '../../lib/logger.js';
import { ExtensionConfigError } from '../errors.js';
import type {
  StdioMcpServerConfig,
  StreamableHttpMcpServerConfig,
} from '../config/types.js';

/** Names that must never be forwarded to an MCP child process (SPEC §11.5 / §13). */
const SENSITIVE_ENV_NAME_PATTERN = /(API_KEY|TOKEN|SECRET|PASSWORD)$/iu;

/** Maximum bytes of a single MCP server stderr line kept for logging (SPEC §13). */
const MAX_STDERR_LINE_BYTES = 4 * 1024;

/**
 * Strips credential-like variables from the parent environment so an MCP child
 * process inherits only safe system variables (SPEC §11.5). This mirrors the
 * Bash tool's `sanitizedEnvironment` policy rather than the stricter Hook
 * allow-list: MCP servers are user-installed programs that often legitimately
 * need locale, PATH and so on, so we copy the parent env minus secrets.
 */
export function sanitizedProcessEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_NAME_PATTERN.test(name)) continue;
    result[name] = value;
  }
  return result;
}

/**
 * Merges the sanitized parent environment with the explicitly-configured
 * server env overrides. Configured entries always win, but the baseline is the
 * sanitized parent env so PATH/HOME etc. are present without secrets.
 */
export function buildStdioEnvironment(
  config: StdioMcpServerConfig,
  parentEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const base = sanitizedProcessEnvironment(parentEnv);
  const overrides = config.env ?? {};
  return { ...base, ...overrides };
}

/** Forwards bounded, redacted child-process stderr lines to the logger. */
function attachStderrForward(transport: StdioClientTransport, logger: Logger, serverId: string): void {
  const stream = transport.stderr;
  if (stream === null) return;
  let buffer = '';
  const drain = (chunk: Buffer): void => {
    buffer += chunk.toString('utf8');
    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const rawLine = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      forwardStderrLine(rawLine, logger, serverId);
      newlineIndex = buffer.indexOf('\n');
    }
  };
  stream.on('data', (chunk: unknown) => {
    // The SDK hands over a PassThrough stream whose `data` events carry Buffers.
    if (Buffer.isBuffer(chunk)) drain(chunk);
    else if (typeof chunk === 'string') drain(Buffer.from(chunk));
  });
}

/** Logs one bounded, redacted stderr line as a server-originated warning. */
function forwardStderrLine(line: string, logger: Logger, serverId: string): void {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  const bounded = trimmed.length > MAX_STDERR_LINE_BYTES
    ? `${trimmed.slice(0, MAX_STDERR_LINE_BYTES)}…[truncated]`
    : trimmed;
  logger.warn(`MCP server "${serverId}" stderr`, { line: String(redactSensitive(bounded)) });
}

/** Input handed to the STDIO transport factory. */
export interface StdioTransportInput {
  /** Validated MCP server id (used for logging/redaction only). */
  readonly serverId: string;
  /** Resolved STDIO server configuration. */
  readonly config: StdioMcpServerConfig;
  /** Project logger receiving bounded, redacted stderr. */
  readonly logger: Logger;
  /** Parent environment override (defaults to `process.env`). */
  readonly parentEnv?: NodeJS.ProcessEnv;
}

/**
 * Builds a {@link StdioClientTransport} for one MCP server (SPEC §10.1).
 *
 * The spawned process uses the configured `command`/`args`/`cwd`, an
 * environment built from the sanitized parent plus explicit `env` entries, and
 * **piped** stderr forwarded to the logger. Returning the concrete
 * {@link StdioClientTransport} (which exposes `.pid` and a `.stderr` stream)
 * keeps the manager able to verify process cleanup without a second abstraction.
 */
export function createStdioTransport(input: StdioTransportInput): StdioClientTransport {
  const { serverId, config, logger, parentEnv } = input;
  const transport = new StdioClientTransport({
    command: config.command,
    ...(config.args !== undefined ? { args: [...config.args] } : {}),
    ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
    env: buildStdioEnvironment(config, parentEnv),
    // Pipe stderr so we can forward bounded, redacted lines; never `inherit`,
    // which would let a server write arbitrary bytes (incl. secrets) to the TTY.
    stderr: 'pipe',
  });
  attachStderrForward(transport, logger, serverId);
  return transport;
}

/** Returns true when the platform requires tree-kill to terminate a child. */
function isWindows(): boolean {
  return process.platform === 'win32';
}

/**
 * Forcefully terminates a spawned process tree across platforms (SPEC §13).
 *
 * Mirrors the Bash tool's pattern: on Windows `taskkill /T /F` reaps the whole
 * process tree (MCP servers commonly spawn helpers); elsewhere `kill -PGID`
 * targets the detached process group. Both paths are best-effort and swallow
 * errors for already-dead processes.
 */
export function terminateProcessTree(pid: number): void {
  if (Number.isNaN(pid) || pid <= 0) return;
  if (isWindows()) {
    try {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      /* process already exited — nothing to terminate */
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    /* process group already exited — nothing to terminate */
  }
}

/** Generic transport contract produced by this module (Task 13 adds HTTP). */
export type McpTransport = Transport;

// ---------------------------------------------------------------------------
// Streamable HTTP (SPEC §10.1, §10.4, §6.5)
// ---------------------------------------------------------------------------

/** Loopback hostnames permitted over plain HTTP (SPEC §6.5). */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * Validates a Streamable HTTP endpoint URL against the transport security rules
 * (SPEC §6.5).
 *
 * Non-loopback hosts must use HTTPS; `localhost`, `127.0.0.1` and `::1` may use
 * HTTP. URLs carrying credentials (`user:pass@`) are always rejected, and the
 * parsed URL is returned so the transport factory never re-parses attacker
 * influenced input. The URL object itself is the only thing handed to the SDK
 * transport — query strings and fragments never enter logs, statuses or errors.
 *
 * @throws {ExtensionConfigError} when the URL is invalid, carries credentials
 *   or uses HTTP against a non-loopback host.
 */
export function assertHttpEndpointUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ExtensionConfigError({
      source: 'HTTP endpoint',
      path: 'url',
      reason: 'is not a valid URL',
    });
  }
  if (url.username !== '' || url.password !== '') {
    throw new ExtensionConfigError({
      source: 'HTTP endpoint',
      path: 'url',
      reason: 'must not contain credentials',
    });
  }
  const isLoopback = LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  if (url.protocol !== 'https:' && !isLoopback) {
    throw new ExtensionConfigError({
      source: 'HTTP endpoint',
      path: 'url',
      reason: 'non-loopback hosts must use HTTPS',
    });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ExtensionConfigError({
      source: 'HTTP endpoint',
      path: 'url',
      reason: 'must use the http or https scheme',
    });
  }
  return url;
}

/** Input handed to the Streamable HTTP transport factory. */
export interface StreamableHttpTransportInput {
  /** Validated MCP server id (used for logging/redaction only). */
  readonly serverId: string;
  /** Resolved Streamable HTTP server configuration. */
  readonly config: StreamableHttpMcpServerConfig;
  /**
   * Headers already expanded by {@link resolveHeaderTemplates}. These values
   * are secret: they are placed only on the transport `requestInit` and must
   * never be logged, stored in status or echoed in errors (SPEC §6.4, §13).
   */
  readonly resolvedHeaders: Readonly<Record<string, string>>;
}

/**
 * Builds a {@link StreamableHTTPClientTransport} for one MCP server (SPEC §10.1,
 * §10.4).
 *
 * The URL is re-validated here (defense in depth: the loader also checks it) so
 * the transport only ever receives a loopback-or-HTTPS endpoint. The expanded
 * Authorization headers are attached to `requestInit` and travel with the
 * transport; they are deliberately not copied onto any status or error path, so
 * a connection failure surfaces a redacted message free of header values.
 */
export function createStreamableHttpTransport(
  input: StreamableHttpTransportInput,
): Transport {
  const url = assertHttpEndpointUrl(input.config.url);
  // `requestInit` is the SDK-supported hook for static headers on every request.
  // We freeze the headers object so later mutation of caller-owned state cannot
  // reach the live transport. These values are secret: they live only on the
  // transport and never appear in status, error or log output (SPEC §6.4, §13).
  const headers: Record<string, string> = { ...input.resolvedHeaders };
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: Object.freeze(headers) },
  });
  // The SDK declares `sessionId?: string` on `Transport` but the HTTP transport
  // exposes `get sessionId(): string | undefined`; under `exactOptionalPropertyTypes`
  // those are incompatible even though the class implements the interface at
  // runtime. Widening to `Transport` at this single boundary keeps the manager
  // free of casts and matches how STDIO is already handed to the client.
  return transport as unknown as Transport;
}
