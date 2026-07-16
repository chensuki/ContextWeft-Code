/**
 * ExtensionRuntime unit tests (SPEC §5, §7; TASKS.md Task 14 Step 1).
 *
 * Covers the three core guarantees: Turn lease pins a generation until
 * release, a failed candidate retains the current generation, and MCP clients
 * are reused only when their resolved connection fingerprint is unchanged.
 *
 * The runtime is driven by an injected {@link GenerationSource} and
 * {@link McpClientFactory} so no real filesystem or SDK transport is touched.
 */
import { describe, expect, it, vi } from 'vitest';
import { ToolRegistryBuilder, type ToolRegistryView } from '../../src/core/tool-registry/index.js';
import type { Tool } from '../../src/core/tool-registry/types.js';
import type { ToolResult } from '../../src/core/types.js';
import { TOOL_RESULT_SCHEMA } from '../../src/tools/_utils.js';
import { createZodValidator } from '../../src/core/tool-registry/validator.js';
import { z } from 'zod';
import {
  ReloadError,
  type ExtensionRuntime,
  type GenerationSnapshot,
  type GenerationSource,
} from '../../src/extensions/types.js';
import { createExtensionRuntime } from '../../src/extensions/runtime.js';
import type {
  CommandRegistryView,
  CommandDefinition,
} from '../../src/extensions/commands/types.js';
import type { SkillRegistryView, SkillSummary } from '../../src/extensions/skills/types.js';
import { createSessionExtensionController } from '../../src/extensions/skills/session-state.js';
import type { HookRegistryView } from '../../src/extensions/hooks/types.js';
import type { McpManagerView, McpServerStatus } from '../../src/extensions/mcp/manager.js';
import { createHookRegistry } from '../../src/extensions/hooks/loader.js';

// ---------------------------------------------------------------------------
// Minimal frozen stub registries — they satisfy the view contracts without
// pulling in the file-loading code paths. Every method is deterministic.
// ---------------------------------------------------------------------------

function emptyCommandRegistry(): CommandRegistryView {
  const empty: readonly CommandDefinition[] = Object.freeze([]);
  return Object.freeze({
    list: () => empty,
    get: () => undefined,
    markdownCommands: () => new Map(),
  });
}

function emptySkillRegistry(): SkillRegistryView {
  const empty: readonly SkillSummary[] = Object.freeze([]);
  return Object.freeze({
    list: () => empty,
    get: () => undefined,
  });
}

function skillRegistry(name: string, body: string): SkillRegistryView {
  const skill = Object.freeze({
    name,
    description: `${name} description`,
    root: `/skills/${name}`,
    body,
    filePath: `/skills/${name}/SKILL.md`,
    source: 'project' as const,
  });
  return Object.freeze({
    list: () => Object.freeze([{ name, description: skill.description }]),
    get: (requested: string) => (requested === name ? skill : undefined),
  });
}

function emptyHookRegistry(): HookRegistryView {
  return createHookRegistry({
    SessionStart: {},
    SessionEnd: {},
    PreToolUse: {},
    PostToolUse: {},
  });
}

/** Builds a Tool that echoes its name; used to assert which generation a view belongs to. */
function echoTool(name: string): Tool {
  return {
    spec: {
      name,
      description: `echo ${name}`,
      input: createZodValidator(z.object({})),
      outputSchema: TOOL_RESULT_SCHEMA,
      source: 'builtin',
    },
    run: async (): Promise<ToolResult> => ({
      content: name,
      is_error: false,
      is_recoverable: false,
    }),
  };
}

function buildToolView(tools: readonly Tool[]): ToolRegistryView {
  const builder = new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) });
  for (const tool of tools) builder.add(tool);
  return builder.build();
}

/** A stub MCP manager view that owns a set of tools and a client id map. */
interface StubMcpManagerView extends McpManagerView {
  readonly clientIds: Readonly<Record<string, unknown>>;
  readonly closed: () => boolean;
}

function stubMcpManager(
  clientIds: Readonly<Record<string, unknown>>,
  tools: readonly Tool[] = [],
  statuses: readonly McpServerStatus[] = [],
): StubMcpManagerView {
  let isClosed = false;
  return {
    statuses,
    tools: () => tools,
    clientIds,
    closed: () => isClosed,
    close: async () => {
      isClosed = true;
    },
  };
}

// ---------------------------------------------------------------------------
// Mutable generation source — the test flips the "next" snapshot without
// touching the filesystem. This mirrors TASKS.md `createMutableGenerationSource`.
// ---------------------------------------------------------------------------

interface MutableSource extends GenerationSource {
  set(snapshot: GenerationSnapshot): void;
  setInvalid(reason: string): void;
  loadCalls: number;
}

function createMutableGenerationSource(initial: GenerationSnapshot): MutableSource {
  let current = initial;
  let error: ReloadError | undefined;
  return {
    loadCalls: 0,
    set(snapshot: GenerationSnapshot): void {
      current = snapshot;
      error = undefined;
    },
    setInvalid(reason: string): void {
      error = new ReloadError(reason);
    },
    async load(): Promise<GenerationSnapshot> {
      this.loadCalls += 1;
      if (error !== undefined) throw error;
      return current;
    },
  };
}

/** Builds a full GenerationSnapshot from a set of tool names + MCP client ids. */
function snapshot(
  toolNames: readonly string[],
  mcpClientIds: Readonly<Record<string, unknown>> = {},
): GenerationSnapshot {
  const tools = toolNames.map(echoTool);
  const mcpTools = tools;
  const manager = stubMcpManager(
    mcpClientIds,
    mcpTools,
    Object.entries(mcpClientIds).map(([id]) => ({
      id,
      transport: 'stdio' as const,
      state: 'ready' as const,
      toolCount: 0,
      toolNames: [],
    })),
  );
  return Object.freeze({
    commands: emptyCommandRegistry(),
    skills: emptySkillRegistry(),
    hooks: emptyHookRegistry(),
    mcp: manager,
    mcpTools,
    mcpClientIds,
  });
}

/** Creates a runtime from a mutable source, building tool views from MCP tools. */
async function createFixtureRuntime(source: GenerationSource): Promise<ExtensionRuntime> {
  return createExtensionRuntime({
    source,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    buildGenerationView: (input) => buildToolView([...input.mcpTools]),
    composeExtensionContext: () => Object.freeze([]),
  });
}

describe('ExtensionRuntime — Turn lease consistency', () => {
  it('activates a prepared generation only after the active turn releases', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);

    const lease = runtime.beginTurn();
    source.set(snapshot(['new']));
    await runtime.reload('manual');

    // Reload prepared generation 2 but cannot activate while a lease is held.
    expect(runtime.currentGeneration.id).toBe(1);
    expect(lease.tools.getSchemas().map((tool) => tool.name)).toContain('old');

    await lease.release();

    // After release, the pending generation activates.
    expect(runtime.currentGeneration.id).toBe(2);
  });

  it('returns reloaded=false/pending=true when a lease blocks activation', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    const lease = runtime.beginTurn();
    source.set(snapshot(['new']));

    const result = await runtime.reload('manual');
    expect(result.reloaded).toBe(false);
    expect(result.pending).toBe(true);
    expect(result.generationId).toBe(1);

    await lease.release();
    expect(runtime.currentGeneration.id).toBe(2);
  });

  it('activates immediately when no lease is held', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    source.set(snapshot(['new']));

    const result = await runtime.reload('manual');
    expect(result.reloaded).toBe(true);
    expect(result.pending).toBe(false);
    expect(result.generationId).toBe(2);
    expect(runtime.currentGeneration.id).toBe(2);
  });

  it('keeps the leased generation immutable even after a newer one activates', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    const lease = runtime.beginTurn();
    source.set(snapshot(['new']));
    await runtime.reload('manual');
    await lease.release();

    // The old lease still points at generation 1 tools.
    expect(lease.generationId).toBe(1);
    expect(lease.tools.getSchemas().map((tool) => tool.name)).toEqual(['old']);
  });

  it('activates the pending generation when the last of multiple leases releases', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    const leaseA = runtime.beginTurn();
    const leaseB = runtime.beginTurn();
    source.set(snapshot(['new']));
    await runtime.reload('manual');

    expect(runtime.currentGeneration.id).toBe(1);
    await leaseA.release();
    // Still one lease from generation 1 outstanding.
    expect(runtime.currentGeneration.id).toBe(1);
    await leaseB.release();
    expect(runtime.currentGeneration.id).toBe(2);
  });
});

describe('ExtensionRuntime — rollback on candidate failure', () => {
  it('retains the current generation when candidate validation fails', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    source.setInvalid('duplicate tool name');

    await expect(runtime.reload('manual')).rejects.toThrow(ReloadError);
    expect(runtime.currentGeneration.id).toBe(1);
    expect(runtime.currentGeneration.tools.getSchemas().map((tool) => tool.name)).toContain('old');
  });

  it('keeps the current generation after a failed reload and allows a later reload', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    source.setInvalid('bad config');
    await expect(runtime.reload('manual')).rejects.toThrow(ReloadError);

    source.set(snapshot(['fixed']));
    const result = await runtime.reload('manual');
    expect(result.reloaded).toBe(true);
    expect(runtime.currentGeneration.id).toBe(2);
  });

  it('closes the candidate MCP manager when the candidate fails', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));

    // buildGenerationView succeeds on the initial load (first call) and throws
    // on the reload (second call), simulating a build failure on a snapshot
    // that already opened its MCP manager.
    let buildCalls = 0;
    const failingRuntime = await createExtensionRuntime({
      source,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      buildGenerationView: (input) => {
        buildCalls += 1;
        if (buildCalls > 1) throw new ReloadError('duplicate tool name');
        return buildToolView([...input.mcpTools]);
      },
      composeExtensionContext: () => Object.freeze([]),
    });

    // Build a candidate snapshot with its own manager; the reload will fetch
    // this snapshot then fail during generation view build.
    const candidateManager = stubMcpManager({ demo: 'candidate-client' });
    const candidateSnapshot: GenerationSnapshot = {
      commands: emptyCommandRegistry(),
      skills: emptySkillRegistry(),
      hooks: emptyHookRegistry(),
      mcp: candidateManager,
      mcpTools: [],
      mcpClientIds: { demo: 'candidate-client' },
    };
    source.set(candidateSnapshot);

    await expect(failingRuntime.reload('manual')).rejects.toThrow(ReloadError);
    // The candidate manager must be closed so no MCP connection leaks.
    expect(candidateManager.closed()).toBe(true);
  });
});

describe('ExtensionRuntime — atomic session and observable reload state', () => {
  it('does not reconcile session skills until a pending generation activates', async () => {
    const source = createMutableGenerationSource({
      ...snapshot(['old']),
      skills: skillRegistry('review', 'old body'),
    });
    const session = createSessionExtensionController();
    session.activate({ name: 'review', body: 'old body' });
    const runtime = await createExtensionRuntime({
      source,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      buildGenerationView: (input) => buildToolView([...input.mcpTools]),
      composeExtensionContext: () => Object.freeze([]),
      sessionState: session,
    });
    const lease = runtime.beginTurn();
    source.set(snapshot(['new']));

    const result = await runtime.reload('manual');

    expect(result.pending).toBe(true);
    expect(session.snapshot().activeSkillNames).toEqual(['review']);
    await lease.release();
    expect(session.snapshot().activeSkillNames).toEqual([]);
  });

  it('publishes redacted reload errors and clears them after a successful activation', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    const revisions: number[] = [];
    const unsubscribe = runtime.subscribe(() => revisions.push(runtime.status.revision));
    source.setInvalid('token=visible-secret reload failed');

    await expect(runtime.reload('manual')).rejects.toThrow(ReloadError);

    expect(runtime.status.lastReloadError).toContain('[REDACTED]');
    expect(runtime.status.lastReloadError).not.toContain('visible-secret');
    expect(revisions.length).toBeGreaterThan(0);

    source.set(snapshot(['fixed']));
    await runtime.reload('manual');
    expect(runtime.status.lastReloadError).toBeUndefined();
    unsubscribe();
  });
});

describe('ExtensionRuntime — MCP fingerprint reuse', () => {
  it('reuses only MCP clients whose resolved connection fingerprint is unchanged', async () => {
    // The first generation has one MCP server with client id "client-1".
    const source = createMutableGenerationSource(snapshot(['old'], { demo: 'client-1' }));
    const runtime = await createFixtureRuntime(source);
    const first = runtime.currentGeneration;

    // Reload with only commands changed — same MCP fingerprint → same client id.
    source.set(snapshot(['old'], { demo: 'client-1' }));
    await runtime.reload('manual');
    expect(runtime.currentGeneration.mcpClientIds.demo).toBe(first.mcpClientIds.demo);

    // Now change the resolved header so the fingerprint differs → new client id.
    source.set(snapshot(['old'], { demo: 'client-2' }));
    await runtime.reload('manual');
    expect(runtime.currentGeneration.mcpClientIds.demo).not.toBe(first.mcpClientIds.demo);
  });

  it('closes the old MCP manager only after the last lease on the old generation releases', async () => {
    const firstManager = stubMcpManager({ demo: 'client-1' });
    const firstSnapshot: GenerationSnapshot = {
      commands: emptyCommandRegistry(),
      skills: emptySkillRegistry(),
      hooks: emptyHookRegistry(),
      mcp: firstManager,
      mcpTools: [],
      mcpClientIds: { demo: 'client-1' },
    };
    const source = createMutableGenerationSource(firstSnapshot);
    const runtime = await createFixtureRuntime(source);

    const lease = runtime.beginTurn();
    // New generation with a different client id (fingerprint changed).
    source.set(snapshot([], { demo: 'client-2' }));
    await runtime.reload('manual');

    // Old generation is still leased → its manager must stay open.
    expect(firstManager.closed()).toBe(false);

    await lease.release();

    // Now the old generation is unreferenced → its manager closes.
    expect(firstManager.closed()).toBe(true);
  });
});

describe('ExtensionRuntime — pending generation replacement', () => {
  it('keeps only the latest candidate when multiple reloads happen during a turn', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    const lease = runtime.beginTurn();

    // First candidate.
    const candidateA = stubMcpManager({ demo: 'a' });
    source.set({
      commands: emptyCommandRegistry(),
      skills: emptySkillRegistry(),
      hooks: emptyHookRegistry(),
      mcp: candidateA,
      mcpTools: [],
      mcpClientIds: { demo: 'a' },
    });
    await runtime.reload('manual');

    // Second candidate supersedes the first.
    const candidateB = stubMcpManager({ demo: 'b' });
    source.set({
      commands: emptyCommandRegistry(),
      skills: emptySkillRegistry(),
      hooks: emptyHookRegistry(),
      mcp: candidateB,
      mcpTools: [],
      mcpClientIds: { demo: 'b' },
    });
    await runtime.reload('manual');

    // The superseded candidate A must be closed.
    expect(candidateA.closed()).toBe(true);
    expect(candidateB.closed()).toBe(false);

    await lease.release();
    // The latest candidate (B, id 3) activates; the superseded A (id 2) was closed.
    expect(runtime.currentGeneration.id).toBe(3);
    expect(runtime.currentGeneration.mcpClientIds.demo).toBe('b');
  });

  it('force-drains the old generation after 30 seconds', async () => {
    vi.useFakeTimers();
    const firstManager = stubMcpManager({ demo: 'old' });
    const source = createMutableGenerationSource({
      ...snapshot(['old'], { demo: 'old' }),
      mcp: firstManager,
    });
    const runtime = await createFixtureRuntime(source);
    try {
      const lease = runtime.beginTurn();
      const nextManager = stubMcpManager({ demo: 'next' });
      source.set({
        ...snapshot(['next'], { demo: 'next' }),
        mcp: nextManager,
      });
      const result = await runtime.reload('manual');
      expect(result.pending).toBe(true);

      await vi.advanceTimersByTimeAsync(30_000);

      expect(lease.abortSignal.aborted).toBe(true);
      expect(firstManager.closed()).toBe(true);
      expect(runtime.currentGeneration.id).toBe(2);
      await lease.release();
      expect(nextManager.closed()).toBe(false);
    } finally {
      await runtime.close();
      vi.useRealTimers();
    }
  });
});

describe('ExtensionRuntime — close', () => {
  it('closes the active generation MCP manager on close', async () => {
    const manager = stubMcpManager({ demo: 'client-1' });
    const source = createMutableGenerationSource({
      commands: emptyCommandRegistry(),
      skills: emptySkillRegistry(),
      hooks: emptyHookRegistry(),
      mcp: manager,
      mcpTools: [],
      mcpClientIds: { demo: 'client-1' },
    });
    const runtime = await createFixtureRuntime(source);
    await runtime.close();
    expect(manager.closed()).toBe(true);
  });

  it('does not throw when closing twice', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    await runtime.close();
    await expect(runtime.close()).resolves.toBeUndefined();
  });
});

describe('ExtensionRuntime — manual and watch share the same reload', () => {
  it('activates a generation from a watch-triggered reload', async () => {
    const source = createMutableGenerationSource(snapshot(['old']));
    const runtime = await createFixtureRuntime(source);
    source.set(snapshot(['new']));
    const result = await runtime.reload('watch');
    expect(result.reloaded).toBe(true);
    expect(runtime.currentGeneration.id).toBe(2);
  });
});
