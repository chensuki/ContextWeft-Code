/**
 * Runtime generation, Turn lease and atomic reload contracts (SPEC §5, §7).
 *
 * This module declares the orchestration-level types shared between
 * {@link ./runtime.ts} and its consumers (the TUI runner, bootstrap). It is the
 * pure-type seam: no implementation, no SDK imports. The runtime is the only
 * component that assembles commands, skills, hooks and MCP tools into an
 * immutable {@link RuntimeGeneration} and swaps generations atomically.
 */
import type { Message } from '../core/types.js';
import type { ToolRegistryView } from '../core/tool-registry/builder.js';
import type { CommandRegistryView } from './commands/types.js';
import type { HookRegistryView } from './hooks/types.js';
import type { McpServerStatus } from './mcp/manager.js';
import type { SkillRegistryView } from './skills/types.js';

/**
 * An immutable snapshot of every extension subsystem at one point in time
 * (SPEC §5.2).
 *
 * Each successful reload produces a brand-new generation with a fresh id.
 * The generation is the unit of atomicity: either every subsystem swaps at
 * once or none do. Old generations stay alive only while a Turn lease still
 * references them.
 */
export interface RuntimeGeneration {
  /** Monotonically increasing generation id (starts at 1). */
  readonly id: number;
  /** Merged Slash Command set for this generation. */
  readonly commands: CommandRegistryView;
  /** Discovered Skill set (metadata + bodies). */
  readonly skills: SkillRegistryView;
  /** Turn-local immutable tool snapshot (built-ins + skill + MCP tools). */
  readonly tools: ToolRegistryView;
  /** Resolved Hook set for Pre/Post/Session events. */
  readonly hooks: HookRegistryView;
  /** Redacted per-server MCP statuses in stable config order. */
  readonly mcpStatus: readonly McpServerStatus[];
  /**
   * Per-server opaque MCP client identity tokens. Used by tests and status
   * display to assert that a reload reused (or rebuilt) a connection. The
   * tokens are stable identifiers, never secrets or transport handles.
   */
  readonly mcpClientIds: Readonly<Record<string, unknown>>;
}

/**
 * A handle acquired at Turn start that pins one generation for the Turn's
 * duration (SPEC §5.2).
 *
 * The lease guarantees that tool execution, command resolution and extension
 * context all observe the same immutable snapshot even if a reload completes
 * mid-Turn. Releasing the lease is what allows a pending generation to
 * activate (SPEC §5.3).
 */
export interface TurnLease {
  /** The generation id this lease pins. */
  readonly generationId: number;
  /** Command view pinned to the leased generation. */
  readonly commands: CommandRegistryView;
  /** Tool view pinned to the leased generation. */
  readonly tools: ToolRegistryView;
  /** Extension context (skill catalog + active bodies) for this Turn. */
  readonly extensionContext: readonly Message[];
  /** Aborts when the pinned generation exceeds its drain budget or closes. */
  readonly abortSignal: AbortSignal;
  /** Releases the lease, allowing a pending generation to activate. */
  release(): Promise<void>;
}

/** Outcome of a reload attempt (SPEC §7). */
export interface ReloadResult {
  /** Generation id active after the reload settled. */
  readonly generationId: number;
  /** True when a new generation was built and activated. */
  readonly reloaded: boolean;
  /**
   * True when the new generation was prepared but is pending lease release
   * before it can activate (SPEC §5.3).
   */
  readonly pending: boolean;
  /** Redacted deactivation notices from skills removed by the reload. */
  readonly notices: readonly string[];
}

/** Display-safe state published whenever reload-visible runtime state changes. */
export interface ExtensionRuntimeStatus {
  /** Monotonic value used by external-store subscribers. */
  readonly revision: number;
  /** Notices produced by the most recently activated generation. */
  readonly notices: readonly string[];
  /** Redacted reason from the most recent failed reload, if any. */
  readonly lastReloadError?: string;
}

/**
 * The atomic extension runtime (SPEC §5, §7).
 *
 * Owns the active generation, drives candidate reloads and hands out Turn
 * leases. Manual (`/mcp reload`) and automatic (watcher) reloads call the
 * same {@link reload} method so there is a single code path.
 */
export interface ExtensionRuntime {
  /** The generation currently serving Turns. */
  readonly currentGeneration: RuntimeGeneration;
  /** Observable, display-safe reload state. */
  readonly status: ExtensionRuntimeStatus;
  /** Subscribes to generation, notice, and reload-error changes. */
  subscribe(listener: () => void): () => void;
  /** Pins the current generation for one Agent Turn. */
  beginTurn(): TurnLease;
  /** Persists redacted SessionStart Hook context for subsequent Turns. */
  appendSessionHookContext?(context: string): void;
  /** Builds and (when possible) activates a candidate generation. */
  reload(reason: 'manual' | 'watch'): Promise<ReloadResult>;
  /** Tears down the runtime, closing every MCP client and cancelling work. */
  close(): Promise<void>;
}

/**
 * Domain error raised when a candidate generation cannot be built or validated
 * (SPEC §13).
 *
 * The message must reference only the failing subsystem id and a generic
 * reason; it never embeds header values, expanded env values, URL credentials,
 * hook stdin, MCP response bodies or skill bodies.
 */
export class ReloadError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`Extension reload failed: ${reason}`);
    this.name = 'ReloadError';
    this.reason = reason;
  }
}

/**
 * Injected factory that connects one MCP server and returns a manager view
 * (SPEC §10, Task 14).
 *
 * Production wires this to {@link createMcpManager}; tests inject a mock so the
 * runtime is unit-testable without a real SDK transport. The factory receives
 * the resolved config and the env so it can expand header/env templates at the
 * transport boundary, exactly as the production manager does.
 */
export type McpClientFactory = (
  configs: Readonly<Record<string, import('./config/types.js').McpServerConfig>>,
  env: NodeJS.ProcessEnv,
) => Promise<import('./mcp/manager.js').McpManagerView>;

/**
 * Inputs handed to the generation view builder (SPEC §5.4).
 *
 * The runtime delegates tool assembly to an injected function that receives
 * the generation's MCP tools, skill registry and hooks and returns the
 * complete {@link ToolRegistryView}. This keeps the runtime under the 50-line
 * function limit and lets tests supply a minimal builder without the six
 * built-in tools.
 */
export interface GenerationBuildInput {
  /** MCP tool proxies discovered for this generation. */
  readonly mcpTools: readonly import('../core/tool-registry/types.js').Tool[];
  /** Skill registry for UseSkill / ReadSkillResource tool construction. */
  readonly skills: SkillRegistryView;
  /** Hook runner injected into the tool execution pipeline. */
  readonly hooks: import('../core/tool-registry/types.js').HookRunnerView | undefined;
}

/**
 * Abstraction over how a candidate generation's subsystems are loaded
 * (SPEC §7, Task 14 Step 3).
 *
 * The production implementation reads config from disk via
 * {@link loadExtensionConfig}; tests supply a mutable source so they can flip
 * the "next" generation without touching the filesystem. This is the seam that
 * keeps the runtime pure and deterministic.
 */
export interface GenerationSource {
  /** Loads the next candidate generation's subsystem snapshot. */
  load(): Promise<GenerationSnapshot>;
}

/**
 * A fully-resolved but not-yet-activated generation snapshot (SPEC §7).
 *
 * Every subsystem is built and validated before the snapshot is returned; if
 * any step fails the source throws {@link ReloadError} and the runtime keeps
 * the current generation.
 */
export interface GenerationSnapshot {
  readonly commands: CommandRegistryView;
  readonly skills: SkillRegistryView;
  readonly hooks: HookRegistryView;
  /** Per-server MCP manager view (already connected). */
  readonly mcp: import('./mcp/manager.js').McpManagerView;
  /** MCP tools extracted from the manager view. */
  readonly mcpTools: readonly import('../core/tool-registry/types.js').Tool[];
  /** Opaque per-server client identity tokens for reuse comparison. */
  readonly mcpClientIds: Readonly<Record<string, unknown>>;
}
