import type { z } from 'zod';
import type { ToolResult } from '../types.js';
import type { ToolInputValidator } from './validator.js';

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly input: ToolInputValidator;
  readonly outputSchema: z.ZodTypeAny;
  readonly source: 'builtin' | 'skill' | `mcp:${string}`;
}

export interface ToolContext {
  readonly cwd: string;
  readonly abortSignal: AbortSignal;
}

export interface Tool {
  readonly spec: ToolSpec;
  run(input: unknown, context: ToolContext): Promise<ToolResult>;
}

export interface PermissionDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

/**
 * Aggregate outcome of running all Hooks for one event (SPEC §11.3 / §11.4).
 *
 * This is the structural contract the registry consumes; it mirrors the
 * `HookEventResult` shape produced by the extensions Hook runner without
 * importing the extensions module. `error` only terminates the pipeline for
 * PreToolUse (fail-closed); for other events the caller treats it as a warning.
 */
export interface HookEventResult {
  /** Concatenated context strings appended to the surrounding result. */
  readonly context: string;
  /** Set when a PreToolUse Hook blocked execution. */
  readonly blocked?: { readonly reason: string };
  /** Set when a PreToolUse Hook errored (fail-closed). */
  readonly error?: { readonly hookId: string; readonly message: string };
  /** Non-fatal warnings surfaced by the runner (display-only). */
  readonly warnings: readonly string[];
}

/**
 * Lifecycle events the ToolRegistry pipeline dispatches to a Hook set
 * (SPEC §11.1). Only the tool-scoped events are meaningful here.
 */
export type ToolHookEvent = 'PreToolUse' | 'PostToolUse';

/**
 * Read-only Hook runner contract injected into the ToolRegistry view
 * (SPEC §11.2).
 *
 * The registry never imports the extensions Hook module directly: the runner is
 * constructed upstream (one per generation) and handed to the builder. This
 * interface exposes only the event-level orchestration the pipeline needs; the
 * registry never sees individual Hook definitions, command lines or
 * environment values, and the runner cannot mutate the tool input.
 */
export interface HookRunnerView {
  /**
   * Runs every Hook for an event and returns the aggregated decision.
   *
   * @param event - PreToolUse or PostToolUse.
   * @param payload - Redacted cwd, toolName and the already-validated input.
   */
  runEvent(
    event: ToolHookEvent,
    payload: { readonly cwd: string; readonly toolName: string; readonly input: unknown },
    abortSignal?: AbortSignal,
  ): Promise<HookEventResult>;
}

export interface ToolRegistryConfig {
  readonly defaultTimeoutMs?: number;
  readonly checkPermission: (
    toolName: string,
    input: unknown,
    context: ToolContext,
  ) => PermissionDecision;
  /** Optional Hook runner for the active generation (SPEC §11.2). */
  readonly hooks?: HookRunnerView;
}
