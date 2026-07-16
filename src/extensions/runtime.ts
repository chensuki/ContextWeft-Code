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
 * MCP client reuse (SPEC §7 step 4) is implemented by generation-source manager
 * wrappers with per-server reference counts. The runtime always closes an old
 * wrapper after its leases drain; shared clients remain alive until the last
 * wrapper releases them.
 */
import { type Logger, redactSensitive } from '../lib/logger.js';
import type { Message } from '../core/types.js';
import type { ToolRegistryView } from '../core/tool-registry/builder.js';
import type { HookRunnerView } from '../core/tool-registry/types.js';
import type { McpManagerView } from './mcp/manager.js';
import type { SkillRegistryView } from './skills/types.js';
import type { SessionExtensionState } from './skills/session-state.js';
import {
  appendSessionHookContext as appendHookContext,
  deactivateMissingSkills,
} from './skills/session-state.js';
import {
  ReloadError,
  type ExtensionRuntime,
  type ExtensionRuntimeStatus,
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
  /** Cancels Turns pinned to this generation on forced drain or shutdown. */
  readonly controller: AbortController;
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
function createHolder(generation: RuntimeGeneration, mcp: McpManagerView): GenerationHolder {
  const resolver: { resolve: (() => void) | undefined } = { resolve: undefined };
  const drained = new Promise<void>((resolve) => {
    resolver.resolve = resolve;
  });
  const resolveDrained = (): void => {
    const resolve = resolver.resolve;
    if (resolve !== undefined) resolve();
  };
  return {
    generation,
    mcp,
    controller: new AbortController(),
    leaseCount: 0,
    drained,
    resolveDrained,
  };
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
  readonly #listeners = new Set<() => void>();
  #active: GenerationHolder | undefined;
  #pending: GenerationHolder | undefined;
  #drainTimer: ReturnType<typeof setTimeout> | undefined;
  #status: ExtensionRuntimeStatus = Object.freeze({
    revision: 0,
    notices: Object.freeze([]),
  });
  #nextId = 0;
  #closed = false;

  constructor(options: ExtensionRuntimeOptions) {
    this.#options = options;
  }

  /** Builds the initial generation; fails fast on local config errors. */
  async init(): Promise<void> {
    if (this.#active !== undefined) return;
    await this.#activate(await this.#buildHolder());
  }

  get currentGeneration(): RuntimeGeneration {
    const active = this.#active;
    if (active === undefined) {
      throw new Error('ExtensionRuntime not initialized; call init() first');
    }
    return active.generation;
  }

  get status(): ExtensionRuntimeStatus {
    return this.#status;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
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
      abortSignal: holder.controller.signal,
      async release(): Promise<void> {
        if (released) return;
        released = true;
        await runtime.#releaseLease(holder);
      },
    });
  }

  appendSessionHookContext(context: string): void {
    const controller = this.#options.sessionState;
    if (controller === undefined) return;
    controller.replace(appendHookContext(controller.snapshot(), context));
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
      this.#publish(Object.freeze([]), message);
      this.#options.logger.error('Extension reload failed', { reason, error: message });
      throw error instanceof ReloadError ? error : new ReloadError(message);
    }

    const active = this.#active;
    if (active === undefined || active.leaseCount === 0) {
      // No outstanding leases → activate immediately.
      notices = await this.#activate(holder);
      return { generationId: holder.generation.id, reloaded: true, pending: false, notices };
    }

    // Leases outstanding → replace any existing pending candidate and keep this one.
    await this.#replacePending(holder);
    this.#publish(Object.freeze([]));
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

      return createHolder(generation, snapshot.mcp);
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
    const remaining = generation.skills
      .list()
      .map((summary) => {
        const loaded = generation.skills.get(summary.name);
        return loaded !== undefined ? { name: loaded.name, body: loaded.body } : undefined;
      })
      .filter((entry): entry is { name: string; body: string } => entry !== undefined);
    const result = deactivateMissingSkills(snapshot, remaining);
    if (result.state !== snapshot) controller.replace(result.state);
    return result.notices;
  }

  /** Activates a new holder, draining the old one with a timeout. */
  async #activate(holder: GenerationHolder): Promise<readonly string[]> {
    const old = this.#active;
    const notices = this.#reconcileSkills(holder.generation);
    this.#active = holder;
    this.#pending = undefined;
    this.#clearDrainTimer();
    this.#publish(notices);
    if (old === undefined) return notices;

    if (old.mcp !== holder.mcp) await this.#closeHolder(old);
    old.resolveDrained();
    return notices;
  }

  /** Publishes a frozen, credential-redacted runtime status to subscribers. */
  #publish(notices: readonly string[], lastReloadError?: string): void {
    const redacted =
      lastReloadError === undefined ? undefined : String(redactSensitive(lastReloadError));
    this.#status = Object.freeze({
      revision: this.#status.revision + 1,
      notices: Object.freeze([...notices]),
      ...(redacted !== undefined ? { lastReloadError: redacted } : {}),
    });
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch {
        this.#options.logger.warn('Extension runtime subscriber failed');
      }
    }
  }

  /** Releases one generation's manager wrapper after its leases drain. */
  async #closeHolder(holder: GenerationHolder): Promise<void> {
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
    this.#armDrainTimer();
    if (existing === undefined) return;
    // The superseded candidate's MCP manager is exclusive to it (never shared
    // with the active generation), so close it unconditionally.
    await this.#safeClose(existing.mcp, 'superseded by newer candidate');
  }

  /** Starts the single 30-second drain budget for the active generation. */
  #armDrainTimer(): void {
    if (this.#drainTimer !== undefined) return;
    this.#drainTimer = setTimeout(async () => {
      this.#drainTimer = undefined;
      await this.#forceDrainActive();
    }, MAX_DRAIN_MS);
  }

  /** Force-activates the latest candidate and closes the timed-out generation. */
  async #forceDrainActive(): Promise<void> {
    const old = this.#active;
    const pending = this.#pending;
    if (this.#closed || old === undefined || pending === undefined) return;
    old.leaseCount = 0;
    old.controller.abort(new Error('Extension generation drain timed out'));
    old.resolveDrained();
    this.#options.logger.warn('Extension generation drain timed out, forcing close', {
      generationId: old.generation.id,
    });
    await this.#activate(pending);
  }

  /** Cancels a pending drain deadline after normal activation or shutdown. */
  #clearDrainTimer(): void {
    if (this.#drainTimer === undefined) return;
    clearTimeout(this.#drainTimer);
    this.#drainTimer = undefined;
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
      await this.#activate(pending);
    }
  }

  /** Closes every live holder on shutdown. */
  async #closeAll(): Promise<void> {
    this.#clearDrainTimer();
    const holders: GenerationHolder[] = [];
    if (this.#pending !== undefined) holders.push(this.#pending);
    if (this.#active !== undefined) holders.push(this.#active);
    this.#pending = undefined;
    this.#active = undefined;
    await Promise.all(
      holders.map(async (holder) => {
        holder.controller.abort(new Error('Extension runtime closing'));
        await this.#safeClose(holder.mcp, 'runtime shutdown');
      }),
    );
  }

  #requireActive(): GenerationHolder {
    if (this.#closed) throw new ReloadError('runtime is closed');
    if (this.#active === undefined) throw new Error('ExtensionRuntime not initialized');
    return this.#active;
  }
}
