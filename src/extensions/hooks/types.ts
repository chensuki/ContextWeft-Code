/**
 * Shared type definitions for the M2 Hook subsystem (SPEC §11).
 *
 * Hooks are external lifecycle programs launched through the platform shell.
 * They receive a single redacted JSON event on stdin and communicate their
 * decision through the documented exit protocol (SPEC §11.3). This module
 * declares the public types shared by the loader, the runner and the
 * ToolRegistry integration. It deliberately mirrors the event vocabulary
 * already declared in {@link ../config/types.ts} to keep the runner free of
 * upward config imports while remaining the single source of truth for the
 * runtime contracts.
 */

/** Lifecycle events M2 may dispatch to a Hook (SPEC §11.1). */
export const HOOK_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'PreToolUse',
  'PostToolUse',
] as const;

/** A lifecycle event that may trigger Hook execution. */
export type HookEvent = (typeof HOOK_EVENTS)[number];

/**
 * Input passed to a Hook program (SPEC §11.3).
 *
 * `toolName` and `input` are only meaningful for the tool events; the runner
 * omits them for session events so the serialized event stays minimal. The
 * runner must already redact credentials before building this object — it is
 * written to the child's stdin as-is.
 */
export interface HookEventPayload {
  readonly event: HookEvent;
  readonly cwd: string;
  /** Present only for PreToolUse/PostToolUse. */
  readonly toolName?: string;
  /** Present only for PreToolUse/PostToolUse; already redacted upstream. */
  readonly input?: unknown;
}

/** A Hook configuration resolved for one generation. */
export interface HookDefinition {
  /** Stable Hook identifier used for ordering and error messages. */
  readonly id: string;
  /** Lifecycle event this Hook is subscribed to. */
  readonly event: HookEvent;
  /** Shell command line. Never echoed verbatim in user-facing messages. */
  readonly command: string;
  /** Tie-breaker key; lower runs first. Defaults to 0 (SPEC §11.1). */
  readonly order: number;
  /** Per-Hook timeout override in ms; falls back to the runner default. */
  readonly timeoutMs?: number;
}

/** Default Hook timeout (SPEC §11.5). */
export const DEFAULT_HOOK_TIMEOUT_MS = 5_000;

/** Maximum bytes captured from one Hook's stdout or stderr (SPEC §11.4). */
export const MAX_HOOK_OUTPUT_BYTES = 64 * 1024;

/**
 * Domain error raised when a Hook fails to execute, times out, is cancelled,
 * or emits an invalid protocol response.
 *
 * The message references the Hook id and a generic reason only. It must never
 * embed the Hook's original stdin, command line, environment values, stdout or
 * stderr contents — those may carry user secrets (SPEC §13).
 */
export class HookExecutionError extends Error {
  readonly hookId: string;
  readonly event: HookEvent;
  readonly kind:
    | 'timeout'
    | 'cancelled'
    | 'exit'
    | 'signal'
    | 'invalid-output'
    | 'spawn';

  constructor(input: {
    readonly hookId: string;
    readonly event: HookEvent;
    readonly kind: HookExecutionError['kind'];
    readonly reason: string;
  }) {
    super(`Hook "${input.hookId}" (${input.event}) ${input.reason}`);
    this.name = 'HookExecutionError';
    this.hookId = input.hookId;
    this.event = input.event;
    this.kind = input.kind;
  }
}

/**
 * Outcome of running a single Hook against one event (SPEC §11.3).
 *
 * - `allowed`: exit 0; an optional `context` string may be appended to the
 *   surrounding ToolResult or session context.
 * - `blocked`: exit 2 with a structured `reason`; only PreToolUse blocks the
 *   tool pipeline.
 * - `error`: any other exit code, signal, timeout, abort, oversized output or
 *   invalid JSON. PreToolUse errors fail-closed; other events log a redacted
 *   warning and continue.
 */
export type HookRunResult =
  | { readonly status: 'allowed'; readonly context?: string }
  | { readonly status: 'blocked'; readonly reason: string }
  | { readonly status: 'error'; readonly error: HookExecutionError };

/** Aggregate outcome of running all Hooks for one event. */
export interface HookEventResult {
  /** Concatenated context strings from Hooks that returned `allowed`. */
  readonly context: string;
  /** Set when at least one PreToolUse Hook blocked execution. */
  readonly blocked?: { readonly reason: string };
  /** Set when at least one PreToolUse Hook errored (fail-closed). */
  readonly error?: HookExecutionError;
  /** Non-fatal warnings (non-PreToolUse errors). Redacted, display-only. */
  readonly warnings: readonly string[];
}

/**
 * Read-only view over the resolved Hook set for one generation (SPEC §11.1).
 *
 * The view is frozen and shares no mutable state with the loader. It only
 * exposes the hooks needed for execution; command lines and ordering metadata
 * surface to `/hooks status` through a separate redacted projection, never
 * through this interface.
 */
export interface HookRegistryView {
  /** Returns Hook definitions for an event, sorted by order then id. */
  forEvent(event: HookEvent): readonly HookDefinition[];
  /** Returns true when no Hook is registered for any event. */
  isEmpty(): boolean;
}
