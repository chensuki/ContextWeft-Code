/**
 * M2 extension performance measurements (SPEC §15.4; TASKS.md Task 18 Step 2).
 *
 * Measures three local, offline scenarios that exercise the M2 extension
 * runtime without touching any MCP network connection:
 *
 * 1. **Runtime assembly** (P95 < 100ms): building an empty-config
 *    {@link ExtensionRuntime} from a generation source — the cold-start cost
 *    of commands + skills + hooks + tool view.
 * 2. **Local generation build** (P95 < 500ms): a `manual` reload that builds
 *    a fresh generation from a pre-resolved snapshot. No MCP server is
 *    connected, so this isolates the debounce → generation-ready work.
 * 3. **No-op Hook framework overhead** (P95 < 100ms): running the Hook runner
 *    orchestration (spawn → read stdin → exit 0) against the `allow` fixture.
 *    The user-script time is near-zero; this captures the protocol tax.
 *
 * Reuses the M1 {@link nearestRankPercentile} / {@link measureScenario} helpers
 * so the warmup (5) and sample (30) counts match the acceptance checklist.
 */
import { pathToFileURL } from 'node:url';
import { ToolRegistryBuilder } from '../../src/core/tool-registry/index.js';
import type { ToolRegistryView } from '../../src/core/tool-registry/builder.js';
import { createExtensionRuntime } from '../../src/extensions/runtime.js';
import { createHookRegistry } from '../../src/extensions/hooks/loader.js';
import { createHookRunner } from '../../src/extensions/hooks/runner.js';
import type {
  GenerationSnapshot,
  GenerationSource,
  ExtensionRuntime,
} from '../../src/extensions/types.js';
import type { HookRegistryView } from '../../src/extensions/hooks/types.js';
import type {
  CommandRegistryView,
  CommandDefinition,
} from '../../src/extensions/commands/types.js';
import type { SkillRegistryView, SkillSummary } from '../../src/extensions/skills/types.js';
import type { McpManagerView, McpServerStatus } from '../../src/extensions/mcp/manager.js';
import type { Logger } from '../../src/lib/logger.js';
import { measureScenario, nearestRankPercentile, type Measurement } from './measure.js';

export { nearestRankPercentile };

/** Performance budget per scenario (SPEC §15.4). */
export const BUDGETS = Object.freeze({
  runtimeAssemblyP95Ms: 100,
  generationBuildP95Ms: 500,
  hookOverheadP95Ms: 100,
});

/** Minimal report shape consumed by the executable budget gate. */
export interface ExtensionPerformanceReport {
  readonly runtimeAssembly: { readonly p95Ms: number };
  readonly generationBuild: { readonly p95Ms: number };
  readonly hookOverhead: { readonly p95Ms: number };
}

/** Returns deterministic descriptions for every exceeded M2 performance budget. */
export function findBudgetBreaches(report: ExtensionPerformanceReport): readonly string[] {
  const breaches: string[] = [];
  if (report.runtimeAssembly.p95Ms > BUDGETS.runtimeAssemblyP95Ms) {
    breaches.push(
      `runtimeAssembly P95 ${report.runtimeAssembly.p95Ms.toFixed(2)}ms > ${BUDGETS.runtimeAssemblyP95Ms}ms`,
    );
  }
  if (report.generationBuild.p95Ms > BUDGETS.generationBuildP95Ms) {
    breaches.push(
      `generationBuild P95 ${report.generationBuild.p95Ms.toFixed(2)}ms > ${BUDGETS.generationBuildP95Ms}ms`,
    );
  }
  if (report.hookOverhead.p95Ms > BUDGETS.hookOverheadP95Ms) {
    breaches.push(
      `hookOverhead P95 ${report.hookOverhead.p95Ms.toFixed(2)}ms > ${BUDGETS.hookOverheadP95Ms}ms`,
    );
  }
  return Object.freeze(breaches);
}

/** A no-op logger that discards every line (perf measurements are silent). */
function silentLogger(): Logger {
  return Object.freeze({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
}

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
  return Object.freeze({ list: () => empty, get: () => undefined });
}

function emptyHookRegistry(): HookRegistryView {
  return createHookRegistry({
    SessionStart: {},
    SessionEnd: {},
    PreToolUse: {},
    PostToolUse: {},
  });
}

/** A stub MCP manager view that owns no tools and closes instantly. */
function emptyMcpManager(): McpManagerView {
  return Object.freeze({
    statuses: Object.freeze([]) as readonly McpServerStatus[],
    clientIds: Object.freeze({}),
    tools: () => Object.freeze([]),
    close: async () => {},
  });
}

/**
 * Builds the empty-config snapshot reused across measurements.
 *
 * Every subsystem is the minimal legal view; no file IO, no MCP transport.
 * The same frozen instance is handed to every reload so the measurement
 * captures only the runtime's generation-build work, not repeated loading.
 */
function emptySnapshot(): GenerationSnapshot {
  return Object.freeze({
    commands: emptyCommandRegistry(),
    skills: emptySkillRegistry(),
    hooks: emptyHookRegistry(),
    mcp: emptyMcpManager(),
    mcpTools: Object.freeze([]),
    mcpClientIds: Object.freeze({}) as Readonly<Record<string, unknown>>,
  });
}

/** A source that always returns the same empty snapshot (no IO, no network). */
function emptySource(): GenerationSource {
  const snapshot = emptySnapshot();
  return { load: async () => snapshot };
}

/** Builds the immutable tool view from a generation's inputs (perf path). */
function buildGenerationView(): ToolRegistryView {
  return new ToolRegistryBuilder({
    checkPermission: () => ({ allowed: true }),
  }).build();
}

/** Assembles an empty-config ExtensionRuntime; closes it on return. */
async function assembleRuntime(): Promise<void> {
  const runtime = await createExtensionRuntime({
    source: emptySource(),
    logger: silentLogger(),
    buildGenerationView: () => buildGenerationView(),
    composeExtensionContext: () => Object.freeze([]),
  });
  await runtime.close();
}

/** Reloads an existing runtime to build a fresh local generation (no network). */
async function reloadGeneration(runtime: ExtensionRuntime): Promise<void> {
  await runtime.reload('manual');
}

/** Platform-shell no-op used to exclude a user runtime's startup cost. */
function hookCommand(): string {
  return process.platform === 'win32' ? 'exit /b 0' : 'true';
}

/**
 * Runs one no-op Hook event through the runner to capture the framework tax.
 *
 * A shell built-in exits immediately, so the measurement excludes Node or any
 * other user-program startup and captures only the protocol framework tax.
 */
async function runNoopHook(runner: ReturnType<typeof createHookRunner>): Promise<void> {
  await runner.runEvent('PreToolUse', { cwd: process.cwd(), toolName: 'perf', input: {} });
}

/**
 * Measures repeated reloads against one runtime, closing it afterwards.
 *
 * Reusing a single runtime isolates the generation-build work from the initial
 * assembly cost, which is measured separately.
 */
async function measureGenerationBuild(): Promise<Measurement> {
  const runtime = await createExtensionRuntime({
    source: emptySource(),
    logger: silentLogger(),
    buildGenerationView: () => buildGenerationView(),
    composeExtensionContext: () => Object.freeze([]),
  });
  try {
    return await measureScenario('generationBuild', () => reloadGeneration(runtime));
  } finally {
    await runtime.close();
  }
}

/** Builds the full perf report, closing any long-lived runtime. */
async function buildReport(): Promise<
  Readonly<
    ExtensionPerformanceReport & {
      readonly budgets: typeof BUDGETS;
      readonly note: string;
    }
  >
> {
  const runtimeAssembly = await measureScenario('runtimeAssembly', assembleRuntime);
  const generationBuild = await measureGenerationBuild();

  const hooks = createHookRegistry({
    SessionStart: {},
    SessionEnd: {},
    PreToolUse: { audit: { command: hookCommand(), order: 0 } },
    PostToolUse: {},
  });
  const runner = createHookRunner(hooks, {
    cwd: process.cwd(),
    env: process.env,
    abortSignal: new AbortController().signal,
  });
  const hookOverhead = await measureScenario('hookOverhead', () => runNoopHook(runner));

  return Object.freeze({
    runtimeAssembly,
    generationBuild,
    hookOverhead,
    budgets: BUDGETS,
    note: 'All scenarios are offline; MCP network connections are excluded.',
  });
}

/** CLI entry point; writes the JSON report and sets exit code on threshold breach. */
async function main(): Promise<void> {
  try {
    const report = await buildReport();
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    const breaches = findBudgetBreaches(report);
    if (breaches.length > 0) {
      process.stderr.write(`Performance budget breaches:\n${breaches.join('\n')}\n`);
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === invokedPath) void main();
