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
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Logger } from '../../lib/logger.js';
import { redactSensitive } from '../../lib/logger.js';
import type { StdioMcpServerConfig } from '../config/types.js';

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
