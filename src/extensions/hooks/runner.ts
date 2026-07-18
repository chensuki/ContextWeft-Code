/**
 * Bounded Hook subprocess executor and event orchestrator (SPEC §11.3 / §11.4
 * / §11.5).
 *
 * The runner is the only component that launches Hook programs. It owns the
 * subprocess protocol: a single redacted JSON event on stdin, exit-code
 * decision mapping, 64KiB per-stream output cap, the 5s default timeout and
 * AbortSignal propagation. Environment sanitization lives in
 * {@link ./environment.ts}; the runner composes it with an injected base env
 * so tests can drive deterministic behavior without reading `process.env`.
 *
 * Fail policy (SPEC §11.3):
 *   - PreToolUse stops on the first `blocked` or `error` and refuses to run
 *     the tool (fail-closed).
 *   - SessionStart/SessionEnd/PostToolUse downgrade a single Hook `error` to
 *     a redacted warning and continue with the remaining Hooks.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { redactSensitive } from '../../lib/logger.js';
import { terminateProcessTree } from '../../lib/process-tree.js';
import { buildHookEnvironment } from './environment.js';
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  HookExecutionError,
  MAX_HOOK_OUTPUT_BYTES,
  type HookDefinition,
  type HookEvent,
  type HookEventPayload,
  type HookEventResult,
  type HookRegistryView,
  type HookRunResult,
} from './types.js';

export type {
  HookEventResult,
  HookRegistryView,
  HookRunResult,
} from './types.js';
export { HookExecutionError } from './types.js';

/** Cap a captured output buffer at {@link MAX_HOOK_OUTPUT_BYTES}. */
function boundedOutput(buffer: Buffer): string {
  if (buffer.byteLength <= MAX_HOOK_OUTPUT_BYTES) return buffer.toString('utf8');
  // Keep the head; truncation is reported as a generic reason, never echoing
  // the tail which might contain a leaked credential.
  return buffer.subarray(0, MAX_HOOK_OUTPUT_BYTES).toString('utf8');
}

/** Kills the spawned shell and its direct children across platforms. */
function terminateProcess(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return Promise.resolve();
  return terminateProcessTree(child.pid, () => child.kill('SIGTERM'));
}

/** Decodes stdout JSON without echoing the raw text in thrown errors. */
function parseStdoutJson(
  stdout: string,
  hook: HookDefinition,
): { readonly context?: string; readonly reason?: string } {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw stdoutError(hook, 'returned non-JSON stdout');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw stdoutError(hook, 'stdout must be a JSON object');
  }
  return pickContextReason(parsed as Record<string, unknown>, hook);
}

function stdoutError(hook: HookDefinition, reason: string): HookExecutionError {
  return new HookExecutionError({
    hookId: hook.id,
    event: hook.event,
    kind: 'invalid-output',
    reason,
  });
}

function pickContextReason(
  obj: Record<string, unknown>,
  hook: HookDefinition,
): { readonly context?: string; readonly reason?: string } {
  const { context, reason } = obj;
  if (context !== undefined && typeof context !== 'string') {
    throw stdoutError(hook, 'stdout "context" must be a string');
  }
  if (reason !== undefined && typeof reason !== 'string') {
    throw stdoutError(hook, 'stdout "reason" must be a string');
  }
  const result: { context?: string; reason?: string } = {};
  if (typeof context === 'string') result.context = context;
  if (typeof reason === 'string') result.reason = reason;
  return result;
}

/** Maps a non-zero exit into a redacted HookExecutionError reason. */
function reasonForUnexpectedExit(code: number | null): string {
  return code === null ? 'terminated by signal' : `exited with code ${String(code)}`;
}

function toErrorResult(
  hook: HookDefinition,
  kind: HookExecutionError['kind'],
  reason: string,
): HookRunResult {
  return {
    status: 'error',
    error: new HookExecutionError({ hookId: hook.id, event: hook.event, kind, reason }),
  };
}

/** Resolves an exit-code 0 run into an `allowed` result with optional context. */
function allowedFromStdout(stdout: Buffer, hook: HookDefinition): HookRunResult {
  try {
    const parsed = parseStdoutJson(boundedOutput(stdout), hook);
    return parsed.context !== undefined
      ? { status: 'allowed', context: parsed.context }
      : { status: 'allowed' };
  } catch (error) {
    return { status: 'error', error: error as HookExecutionError };
  }
}

/** Resolves an exit-code 2 run into a `blocked` result, or error on bad JSON. */
function blockedFromStdout(stdout: Buffer, hook: HookDefinition): HookRunResult {
  try {
    const parsed = parseStdoutJson(boundedOutput(stdout), hook);
    const reason = typeof parsed.reason === 'string' ? parsed.reason : 'blocked by hook';
    return { status: 'blocked', reason };
  } catch (error) {
    return { status: 'error', error: error as HookExecutionError };
  }
}

/** Mutable bookkeeping shared across the event handlers of one run. */
interface RunState {
  timedOut: boolean;
  cancelled: boolean;
  outputExceeded: boolean;
  stdout: Buffer;
  termination: Promise<void> | undefined;
}

/** Starts process-tree cleanup once; finalization awaits the same promise. */
function requestTermination(state: RunState, child: ChildProcess): void {
  state.termination ??= terminateProcess(child);
}

/** Captures at most the remaining stdout budget and flags oversized output. */
function captureStdout(state: RunState, chunk: Buffer, child: ChildProcess): void {
  const remaining = MAX_HOOK_OUTPUT_BYTES - state.stdout.byteLength;
  if (remaining > 0) {
    state.stdout = Buffer.concat([state.stdout, chunk.subarray(0, remaining)]);
  }
  if (chunk.byteLength > remaining) {
    state.outputExceeded = true;
    requestTermination(state, child);
  }
}

/** Consumes stderr without retaining secret-bearing bytes and enforces its budget. */
function captureStderr(state: RunState, bytes: number, child: ChildProcess): void {
  if (bytes <= 0 || state.outputExceeded) return;
  state.outputExceeded = bytes > MAX_HOOK_OUTPUT_BYTES;
  if (state.outputExceeded) requestTermination(state, child);
}

/** Wires the timeout + abort guards; returns the disposer used on finalize. */
function armGuards(
  child: ChildProcess,
  dependencies: HookRunnerDependencies,
  timeoutMs: number,
  state: RunState,
): { dispose: () => void } {
  const timeout = setTimeout(() => {
    state.timedOut = true;
    requestTermination(state, child);
  }, timeoutMs);
  const onAbort = (): void => {
    state.cancelled = true;
    requestTermination(state, child);
  };
  dependencies.abortSignal.addEventListener('abort', onAbort, { once: true });
  if (dependencies.abortSignal.aborted) onAbort();
  return {
    dispose: () => {
      clearTimeout(timeout);
      dependencies.abortSignal.removeEventListener('abort', onAbort);
    },
  };
}

/** Resolves the run from a `close` event, honoring timeout/abort/signal. */
function resolveOnClose(
  code: number | null,
  signal: NodeJS.Signals | null,
  hook: HookDefinition,
  state: RunState,
  timeoutMs: number,
): HookRunResult {
  if (state.timedOut) {
    return toErrorResult(hook, 'timeout', `timed out after ${String(timeoutMs)}ms`);
  }
  if (state.cancelled) return toErrorResult(hook, 'cancelled', 'cancelled by abort signal');
  if (state.outputExceeded) {
    return toErrorResult(hook, 'invalid-output', 'exceeded the 64KiB output limit');
  }
  if (signal !== null) return toErrorResult(hook, 'signal', 'terminated by signal');
  if (code === 0) return allowedFromStdout(state.stdout, hook);
  if (code === 2) return blockedFromStdout(state.stdout, hook);
  return toErrorResult(hook, 'exit', reasonForUnexpectedExit(code));
}

/** Spawns the Hook child through the platform shell with sanitized env. */
function spawnHookChild(hook: HookDefinition, dependencies: HookRunnerDependencies): ChildProcess {
  const env = buildHookEnvironment(dependencies.env);
  const options: SpawnOptions = {
    cwd: dependencies.cwd,
    env,
    shell: true,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  };
  return spawn(hook.command, options);
}

/** Wires stdout/stdin/error/close handlers, returning the finalize callback. */
function wireChildHandlers(
  child: ChildProcess,
  hook: HookDefinition,
  state: RunState,
  timeoutMs: number,
  resolve: (result: HookRunResult) => void,
  dispose: () => void,
): (outcome: HookRunResult) => void {
  let stderrBytes = 0;
  child.stdout?.on('data', (chunk: Buffer) => captureStdout(state, chunk, child));
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBytes += chunk.byteLength;
    captureStderr(state, stderrBytes, child);
  });
  let finalized = false;
  const finalize = (outcome: HookRunResult): void => {
    if (finalized) return;
    finalized = true;
    dispose();
    void Promise.resolve(state.termination).then(() => resolve(outcome));
  };
  child.once('error', (error) => {
    // Spawn failure: child never started. Reflect only the error class so a
    // resolved path or shell binary name cannot leak.
    finalize(toErrorResult(hook, 'spawn', `failed to start (${error.name})`));
  });
  child.once('close', (code, signal) => {
    finalize(resolveOnClose(code, signal, hook, state, timeoutMs));
  });
  child.stdin?.on('error', () => {
    // Broken pipe is benign: the child may have exited before reading stdin.
  });
  return finalize;
}

/**
 * Executes one Hook definition against an event payload.
 *
 * @param hook - The resolved Hook definition.
 * @param payload - Redacted event written to stdin.
 * @param dependencies - Injected env, cwd and AbortSignal.
 * @param defaultTimeoutMs - Fallback timeout when `hook.timeoutMs` is unset.
 */
export function runHook(
  hook: HookDefinition,
  payload: HookEventPayload,
  dependencies: HookRunnerDependencies,
  defaultTimeoutMs: number = DEFAULT_HOOK_TIMEOUT_MS,
): Promise<HookRunResult> {
  return new Promise((resolve) => {
    const timeoutMs = hook.timeoutMs ?? defaultTimeoutMs;
    const state: RunState = {
      timedOut: false,
      cancelled: false,
      outputExceeded: false,
      stdout: Buffer.alloc(0),
      termination: undefined,
    };
    let child: ChildProcess;
    try {
      child = spawnHookChild(hook, dependencies);
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      resolve(toErrorResult(hook, 'spawn', `failed to start (${name})`));
      return;
    }
    const guards = armGuards(child, dependencies, timeoutMs, state);
    wireChildHandlers(child, hook, state, timeoutMs, resolve, guards.dispose);
    try {
      child.stdin?.end(`${JSON.stringify(redactSensitive(payload))}\n`);
    } catch {
      // stdin already closed; close handler finalizes with the exit status.
    }
  });
}

/** Inputs the runner needs to spawn a child; injected for testability. */
export interface HookRunnerDependencies {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly abortSignal: AbortSignal;
}

/**
 * Read-only runner contract injected into the ToolRegistry view (SPEC §11.2).
 *
 * The view only exposes event-level orchestration; the registry never sees
 * individual Hook definitions, command lines or environment values.
 */
export interface HookRunnerView {
  /** Runs all Hooks for an event and returns the aggregated decision. */
  runEvent(
    event: HookEvent,
    payload: Omit<HookEventPayload, 'event'>,
    toolAbortSignal?: AbortSignal,
  ): Promise<HookEventResult>;
}

/** Mutable accumulator for one event run. */
interface EventAccumulator {
  contexts: string[];
  warnings: string[];
  blocked: { readonly reason: string } | null;
  error: HookExecutionError | null;
  stop: boolean;
}

/** Folds a single Hook result into the running aggregation. */
function foldResult(event: HookEvent, result: HookRunResult, acc: EventAccumulator): void {
  if (result.status === 'allowed') {
    if (result.context !== undefined && result.context.length > 0) {
      acc.contexts.push(result.context);
    }
    return;
  }
  if (result.status === 'blocked') {
    if (event === 'PreToolUse') {
      acc.blocked = { reason: result.reason };
      acc.stop = true;
    }
    // Non-PreToolUse events treat block as a no-op allow.
    return;
  }
  // status === 'error'
  if (event === 'PreToolUse') {
    acc.error = result.error;
    acc.stop = true;
    return;
  }
  acc.warnings.push(`Hook "${result.error.hookId}" failed: ${result.error.kind}`);
}

/** Builds the immutable {@link HookEventResult} from a completed accumulator. */
function toEventResult(acc: EventAccumulator): HookEventResult {
  return Object.freeze({
    context: acc.contexts.join('\n'),
    warnings: Object.freeze(acc.warnings),
    ...(acc.blocked !== null ? { blocked: acc.blocked } : {}),
    ...(acc.error !== null ? { error: acc.error } : {}),
  });
}

/**
 * Creates a {@link HookRunnerView} bound to a Hook set and runtime deps.
 *
 * @param registry - Frozen Hook set for the active generation.
 * @param dependencies - cwd, env and AbortSignal applied to every Hook.
 */
export function createHookRunner(
  registry: HookRegistryView,
  dependencies: HookRunnerDependencies,
): HookRunnerView {
  const runEvent = async (
    event: HookEvent,
    payload: Omit<HookEventPayload, 'event'>,
    toolAbortSignal?: AbortSignal,
  ): Promise<HookEventResult> => {
    const hooks = registry.forEvent(event);
    // Combine the runner's generation-level signal with the per-tool signal so
    // that user cancellation, tool timeout or generation drain all terminate
    // in-flight Hook subprocesses (SPEC §11.3, EVAL-005).
    const combinedSignal =
      toolAbortSignal !== undefined
        ? AbortSignal.any([dependencies.abortSignal, toolAbortSignal])
        : dependencies.abortSignal;
    const acc: EventAccumulator = {
      contexts: [],
      warnings: [],
      blocked: null,
      error: null,
      stop: false,
    };
    for (const hookDef of hooks) {
      const result = await runHook(
        hookDef,
        { event, ...payload },
        {
          ...dependencies,
          abortSignal: combinedSignal,
        },
      );
      foldResult(event, result, acc);
      if (acc.stop) break;
    }
    return toEventResult(acc);
  };
  return Object.freeze({ runEvent });
}
