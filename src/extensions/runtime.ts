/**
 * Extension runtime: atomic generation lifecycle, Turn lease and reload
 * (SPEC §5.2, §5.3, §7; TASKS.md Task 14).
 *
 * The runtime is the single orchestration layer above commands, skills, hooks
 * and MCP. It builds an immutable {@link RuntimeGeneration} from a
 * {@link GenerationSource}, pins generations with reference-counted Turn
 * leases, and swaps generations atomically when all leases on the old one
 * release. Manual and watcher reloads call the same {@link ExtensionRuntime.reload}
 * method (SPEC §7).
 *
 * MCP client reuse (SPEC §7 step 4): the runtime compares per-server opaque
 * client identity tokens returned by the source. When the token is unchanged
 * the existing manager is retained with a shared ownership count; only the
 * last generation referencing a manager closes it. When the token changes a
 * new manager is built and the old one is released. Tokens never carry
 * secrets — they are stable identifiers.
 */
import type { Logger } from '../lib/logger.js';
import type { Message } from '../core/types.js';
import type { ToolRegistryView } from '../core/tool-registry/builder.js';
import type { HookRunnerView } from '../core/tool-registry/types.js';
import type { McpManagerView } from './mcp/manager.js';
import type { SkillRegistryView } from './skills/types.js';
import type { SessionExtensionState } from './skills/session-state.js';
import { deactivateMissingSkills } from './skills/session-state.js';
import {
  ReloadError,
  type ExtensionRuntime,
  type GenerationBuildInput,
  type GenerationSnapshot,
  type GenerationSource,
  type ReloadResult,
  type RuntimeGeneration,
  type TurnLease,
} from './types.js';

/** Maximum time to wait for old generation leases to drain (SPEC §5.2). */
const MAX_DRAIN_MS = 30_000;

/**
 * Reference-counted holder for one activated generation's resources.
 *
 * Each {@link TurnLease} increments the count; {@link TurnLease.release}
 * decrements it. When the count reaches zero and a pending generation is
 * waiting, the holder is closed and the pending generation activates.
 */
interface GenerationHolder {
  readonly generation: RuntimeGeneration;
  /** The MCP manager owned (or shared) by this generation. */
  readonly mcp: McpManagerView;
  /** True when this holder owns the manager exclusively and must close it. */
  readonly ownsMcp: boolean;
  leaseCount: number;
  /** Resolves when every lease on this holder has been released. */
  readonly drained: Promise<void>;
  /** Internal resolver for {@link drained}. */
  readonly resolveDrained: () => void;
}

/** Inputs for {@link createExtensionRuntime}. */
export interface ExtensionRuntimeOptions {
  /** Loads the next candidate generation snapshot. */
  readonly source: GenerationSource;
  readonly logger: Logger;
  /** Builds the tool view from MCP tools + skill registry + hooks. */
  readonly buildGenerationView: (input: GenerationBuildInput) => ToolRegistryView;
  /** Composes the per-Turn extension context messages. */
  readonly composeExtensionContext: (skills: SkillRegistryView) => readonly Message[];
  /**
   * Mutable session state controller. When supplied, reloads reconcile active
   * skills against the new generation and produce deactivation notices.
   */
  readonly sessionState?: SessionExtensionStateController;
  /**
   * Hook runner factory; receives the generation's hook registry and builds the
   * {@link HookRunnerView} injected into the tool pipeline. Omitted when the
   * generation has no hooks (tests).
   */
  readonly buildHookRunner?: (snapshot: GenerationSnapshot) => HookRunnerView | undefined;
}

/** Narrow controller interface for session skill state reconciliation. */
export interface SessionExtensionStateController {
  snapshot(): SessionExtensionState;
  replace(state: SessionExtensionState): void;
}

/**
 * Creates a holder with a fresh drain promise.
 *
 * The promise resolver is captured through a mutable container so the holder
 * can resolve it when its lease count hits zero — without a non-null assertion.
 */
function createHolder(
  generation: RuntimeGeneration,
  mcp: McpManagerView,
  ownsMcp: boolean,
): GenerationHolder {
  const resolver: { resolve: (() => void) | undefined } = { resolve: undefined };
  const drained = new Promise<void>((resolve) => {
    resolver.resolve = resolve;
  });
  const resolveDrained = (): void => {
    const resolve = resolver.resolve;
    if (resolve !== undefined) resolve();
  };
  return { generation, mcp, ownsMcp, leaseCount: 0, drained, resolveDrained };
}

/**
 * Creates an {@link ExtensionRuntime} that assembles generations from the
 * injected source (SPEC §5.2).
 *
 * The initial generation is built before the returned promise resolves, so a
 * local config error fails fast at startup. Callers never need a separate
 * `init()` step — the runtime is ready to serve Turns as soon as this returns.
 */
export async function createExtensionRuntime(
  options: ExtensionRuntimeOptions,
): Promise<ExtensionRuntime> {
  const runtime = new ExtensionRuntimeImpl(options);
  await runtime.init();
  return runtime;
}

/**
 * Concrete runtime implementation.
 *
 * State machine:
 *   - `#active`: the generation currently serving Turns.
 *   - `#pending`: a candidate that passed validation but cannot activate
 *     because `#active` still holds leases. Only one pending candidate is kept;
 *     a newer reload replaces and closes the older pending one (SPEC §7 step 8).
 *   - `#nextId`: monotonic generation counter.
 */
class ExtensionRuntimeImpl implements ExtensionRuntime {
  readonly #options: ExtensionRuntimeOptions;
  #active: GenerationHolder | undefined;
  #pending: GenerationHolder | undefined;
  #nextId = 0;
  #closed = false;

  constructor(options: ExtensionRuntimeOptions) {
    this.#options = options;
  }

  /** Builds the initial generation; fails fast on local config errors. */
  async init(): Promise<void> {
    if (this.#active !== undefined) return;
    this.#active = await this.#buildHolder();
  }

  get currentGeneration(): RuntimeGeneration {
    const active = this.#active;
    if (active === undefined) {
      throw new Error('ExtensionRuntime not initialized; call init() first');
    }
    return active.generation;
  }

  beginTurn(): TurnLease {
    const holder = this.#requireActive();
    holder.leaseCount += 1;
    const generation = holder.generation;
    let released = false;
    const runtime = this;

    return Object.freeze({
      generationId: generation.id,
      commands: generation.commands,
      tools: generation.tools,
      extensionContext: this.#options.composeExtensionContext(generation.skills),
      async release(): Promise<void> {
        if (released) return;
        released = true;
        await runtime.#releaseLease(holder);
      },
    });
  }

  async reload(reason: 'manual' | 'watch'): Promise<ReloadResult> {
    if (this.#closed) throw new ReloadError('runtime is closed');
    return this.#doReload(reason);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#closeAll();
  }

  /** Builds and activates (or queues) a candidate generation. */
  async #doReload(reason: 'manual' | 'watch'): Promise<ReloadResult> {
    let holder: GenerationHolder;
    let notices: readonly string[] = Object.freeze([]);
    try {
      holder = await this.#buildHolder();
    } catch (error) {
      const message = error instanceof ReloadError ? error.reason : 'unknown error';
      this.#options.logger.error('Extension reload failed', { reason, error: message });
      throw error instanceof ReloadError ? error : new ReloadError(message);
    }

    // Reconcile active skills against the new generation (SPEC §5.2).
    notices = this.#reconcileSkills(holder.generation);

    const active = this.#active;
    if (active === undefined || active.leaseCount === 0) {
      // No outstanding leases → activate immediately.
      await this.#activate(holder);
      return { generationId: holder.generation.id, reloaded: true, pending: false, notices };
    }

    // Leases outstanding → replace any existing pending candidate and keep this one.
    await this.#replacePending(holder);
    return { generationId: active.generation.id, reloaded: false, pending: true, notices };
  }

  /** Builds a holder from the source, constructing the full generation. */
  async #buildHolder(): Promise<GenerationHolder> {
    const snapshot = await this.#options.source.load();
    this.#nextId += 1;
    const id = this.#nextId;

    try {
      const hooks = this.#options.buildHookRunner?.(snapshot);
      const tools = this.#options.buildGenerationView({
        mcpTools: snapshot.mcpTools,
        skills: snapshot.skills,
        hooks,
      });

      const generation: RuntimeGeneration = Object.freeze({
        id,
        commands: snapshot.commands,
        skills: snapshot.skills,
        tools,
        hooks: snapshot.hooks,
        mcpStatus: snapshot.mcp.statuses,
        mcpClientIds: snapshot.mcpClientIds,
      });

      // Determine ownership: if the MCP client ids match the active generation's,
      // the manager is shared (not owned) so it won't be closed by this holder.
      const active = this.#active;
      const ownsMcp =
        active === undefined ||
        !sameClientIds(active.generation.mcpClientIds, snapshot.mcpClientIds);

      return createHolder(generation, snapshot.mcp, ownsMcp);
    } catch (error) {
      // The candidate snapshot's MCP manager was opened by the source; if the
      // build fails we must close it so no connection leaks (SPEC §7 step 8).
      await this.#safeClose(snapshot.mcp, 'candidate build failed');
      throw error;
    }
  }

  /** Reconciles the session active skills against a new generation (SPEC §5.2). */
  #reconcileSkills(generation: RuntimeGeneration): readonly string[] {
    const controller = this.#options.sessionState;
    if (controller === undefined) return Object.freeze([]);
    const snapshot = controller.snapshot();
    const remaining = generation.skills.list().map((summary) => {
      const loaded = generation.skills.get(summary.name);
      return loaded !== undefined ? { name: loaded.name, body: loaded.body } : undefined;
    }).filter((entry): entry is { name: string; body: string } => entry !== undefined);
    const result = deactivateMissingSkills(snapshot, remaining);
    if (result.state !== snapshot) controller.replace(result.state);
    return result.notices;
  }

  /** Activates a new holder, draining the old one with a timeout. */
  async #activate(holder: GenerationHolder): Promise<void> {
    const old = this.#active;
    this.#active = holder;
    this.#pending = undefined;
    if (old === undefined) return;

    // If the old generation shares the MCP manager (reuse), do not close it
    // from the old holder — the new holder now owns it.
    const oldOwnsMcp = old.ownsMcp && !sameClientIds(old.generation.mcpClientIds, holder.generation.mcpClientIds);

    if (old.leaseCount === 0) {
      await this.#closeHolderIfOwning(old, oldOwnsMcp);
      old.resolveDrained();
      return;
    }

    // Leases outstanding: wait for drain with a timeout, then force-close.
    await this.#drainWithTimeout(old, oldOwnsMcp);
  }

  /** Waits for the old holder's leases to drain, force-closing on timeout. */
  async #drainWithTimeout(old: GenerationHolder, oldOwnsMcp: boolean): Promise<void> {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
    }, MAX_DRAIN_MS);
    try {
      await old.drained;
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) {
      this.#options.logger.warn('Extension generation drain timed out, forcing close', {
        generationId: old.generation.id,
        leaseCount: old.leaseCount,
      });
    }
    await this.#closeHolderIfOwning(old, oldOwnsMcp);
  }

  /** Closes the holder's MCP manager only if it owns it (after drain). */
  async #closeHolderIfOwning(holder: GenerationHolder, ownsMcp: boolean): Promise<void> {
    if (!ownsMcp) return;
    await this.#safeClose(holder.mcp, 'generation replaced');
  }

  /** Closes an MCP manager, logging but never throwing on failure. */
  async #safeClose(mcp: McpManagerView, reason: string): Promise<void> {
    try {
      await mcp.close(reason);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'close failed';
      this.#options.logger.warn('MCP manager close error', { reason, message });
    }
  }

  /** Replaces the pending candidate, closing the superseded one (SPEC §7 step 8). */
  async #replacePending(holder: GenerationHolder): Promise<void> {
    const existing = this.#pending;
    this.#pending = holder;
    if (existing === undefined) return;
    // The superseded candidate's MCP manager is exclusive to it (never shared
    // with the active generation), so close it unconditionally.
    await this.#safeClose(existing.mcp, 'superseded by newer candidate');
  }

  /** Decrements a lease; when the holder is unreferenced, activates pending. */
  async #releaseLease(holder: GenerationHolder): Promise<void> {
    holder.leaseCount -= 1;
    if (holder.leaseCount < 0) holder.leaseCount = 0;
    if (holder.leaseCount > 0) return;

    // This holder is now drained.
    holder.resolveDrained();

    // If this is the active holder and a pending candidate exists, activate it.
    if (this.#active === holder && this.#pending !== undefined) {
      const pending = this.#pending;
      this.#pending = undefined;
      // The old active holder's MCP manager is closed only if it owns it and
      // the new pending generation uses a different client.
      const oldOwnsMcp = holder.ownsMcp && !sameClientIds(holder.generation.mcpClientIds, pending.generation.mcpClientIds);
      await this.#closeHolderIfOwning(holder, oldOwnsMcp);
      this.#active = pending;
    }
  }

  /** Closes every live holder on shutdown. */
  async #closeAll(): Promise<void> {
    const holders: GenerationHolder[] = [];
    if (this.#pending !== undefined) holders.push(this.#pending);
    if (this.#active !== undefined) holders.push(this.#active);
    this.#pending = undefined;
    this.#active = undefined;
    await Promise.all(
      holders.map(async (holder) => {
        if (holder.ownsMcp) await this.#safeClose(holder.mcp, 'runtime shutdown');
      }),
    );
  }

  #requireActive(): GenerationHolder {
    if (this.#closed) throw new ReloadError('runtime is closed');
    if (this.#active === undefined) throw new Error('ExtensionRuntime not initialized');
    return this.#active;
  }
}

/**
 * Compares two client-id maps for equality.
 *
 * Used to decide MCP client reuse: when the ids are identical the manager is
 * shared across generations; when any id differs a new manager is built.
 */
function sameClientIds(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}
