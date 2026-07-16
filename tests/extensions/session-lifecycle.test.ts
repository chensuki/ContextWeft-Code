/**
 * Session lifecycle: SessionStart runs once and SessionEnd uses the active exit
 * generation (SPEC §5.1, §11.1; TASKS.md Task 16 Step 1).
 *
 * The fixture wires a fully-mocked ExtensionRuntime whose session-hook runner
 * records each event tagged with the generation it ran against. This keeps the
 * test offline (no real MCP transport, no Hook subprocess) while still driving
 * the real {@link createRuntime} assembly path.
 */
import { describe, expect, it } from 'vitest';
import type { HookEventResult } from '../../src/core/tool-registry/types.js';
import type {
  HookEvent,
  HookDefinition,
  HookRegistryView,
} from '../../src/extensions/hooks/types.js';
import type {
  CommandDefinition,
  CommandRegistryView,
} from '../../src/extensions/commands/types.js';
import type { SkillRegistryView, SkillSummary } from '../../src/extensions/skills/types.js';
import type {
  ExtensionRuntime,
  ReloadResult,
  RuntimeGeneration,
  TurnLease,
} from '../../src/extensions/types.js';
import type { ToolRegistryView } from '../../src/core/tool-registry/index.js';
import type { LlmToolDefinition } from '../../src/llm/types.js';
import type { ToolResult } from '../../src/core/types.js';
import type { Logger } from '../../src/lib/logger.js';
import { createRuntime, type CreateRuntimeOptions } from '../../src/bootstrap.js';

// ---------------------------------------------------------------------------
// Minimal frozen stub registries — deterministic, no file IO.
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
  return Object.freeze({ list: () => empty, get: () => undefined });
}

function tagHookRegistry(): HookRegistryView {
  const empty: readonly HookDefinition[] = Object.freeze([]);
  return Object.freeze({ forEvent: () => empty, isEmpty: () => false });
}

function noopToolRegistry(): ToolRegistryView {
  return Object.freeze({
    getSchemas: (): readonly LlmToolDefinition[] => Object.freeze([]),
    execute: async (): Promise<ToolResult> => ({
      content: '',
      is_error: false,
      is_recoverable: false,
    }),
  });
}

// ---------------------------------------------------------------------------
// Fake ExtensionRuntime — flips the active generation on each reload so the
// session-hook recorder can observe the live generation id.
// ---------------------------------------------------------------------------

function createFakeRuntime(): ExtensionRuntime {
  let nextId = 0;
  let active = buildGeneration();

  function buildGeneration(): RuntimeGeneration {
    nextId += 1;
    return Object.freeze({
      id: nextId,
      commands: emptyCommandRegistry(),
      skills: emptySkillRegistry(),
      tools: noopToolRegistry(),
      hooks: tagHookRegistry(),
      mcpStatus: Object.freeze([]),
      mcpClientIds: Object.freeze({}) as Readonly<Record<string, unknown>>,
    });
  }

  return {
    get currentGeneration(): RuntimeGeneration {
      return active;
    },
    status: Object.freeze({ revision: 0, notices: Object.freeze([]) }),
    subscribe(): () => void {
      return () => undefined;
    },
    beginTurn(): TurnLease {
      const generation = active;
      return Object.freeze({
        generationId: generation.id,
        commands: generation.commands,
        tools: generation.tools,
        extensionContext: Object.freeze([]),
        abortSignal: new AbortController().signal,
        release: async () => {},
      });
    },
    async reload(): Promise<ReloadResult> {
      active = buildGeneration();
      return Object.freeze({
        generationId: active.id,
        reloaded: true,
        pending: false,
        notices: Object.freeze([]),
      });
    },
    async close(): Promise<void> {
      // Resources are test-scoped; nothing to tear down in the fake.
    },
  };
}

const ALLOWED: HookEventResult = Object.freeze({
  context: '',
  warnings: Object.freeze([]),
});

// ---------------------------------------------------------------------------
// Fixture: an isolated work area with a recording session-hook runner.
// ---------------------------------------------------------------------------

interface ExtensionFixture {
  readonly env: NodeJS.ProcessEnv;
  readonly logger: Logger;
  readonly cwd: string;
  readonly homeDir: string;
  /** Builds options whose session-hook runner records into the given list. */
  buildOptions(
    events: string[],
    sessionHook?: (event: HookEvent, generationId: number) => Promise<HookEventResult>,
    overrides?: Partial<Pick<CreateRuntimeOptions, 'sessionEndTimeoutMs'>>,
  ): CreateRuntimeOptions;
}

function createExtensionFixture(): ExtensionFixture {
  const env: NodeJS.ProcessEnv = {
    LLM_PROVIDER: 'anthropic',
    LLM_MODEL: 'session-fixture',
    LLM_API_KEY: 'test-key',
  };
  const logger: Logger = {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
  const cwd = process.cwd();
  const homeDir = process.cwd();

  const buildOptions = (
    events: string[],
    sessionHook?: (event: HookEvent, generationId: number) => Promise<HookEventResult>,
    overrides?: Partial<Pick<CreateRuntimeOptions, 'sessionEndTimeoutMs'>>,
  ): CreateRuntimeOptions => {
    const runtime = createFakeRuntime();
    const recorder = async (event: HookEvent, generationId: number): Promise<HookEventResult> => {
      if (sessionHook !== undefined) {
        return sessionHook(event, generationId);
      }
      events.push(`${event}:g${generationId}`);
      return ALLOWED;
    };
    return {
      env,
      logger,
      cwd,
      homeDir,
      extensions: runtime,
      runSessionHook: recorder,
      ...(overrides !== undefined ? overrides : {}),
    };
  };

  return { env, logger, cwd, homeDir, buildOptions };
}

describe('Session lifecycle — bootstrap SessionStart / SessionEnd', () => {
  const fixture = createExtensionFixture();

  it('runs SessionStart once and SessionEnd from the active exit generation', async () => {
    const events: string[] = [];
    const runtime = await createRuntime(fixture.buildOptions(events));
    await runtime.extensions.reload('manual');
    await runtime.close();
    expect(events.filter((event) => event === 'SessionStart:g1')).toHaveLength(1);
    expect(events.at(-1)).toBe('SessionEnd:g2');
  });

  it('runs SessionStart exactly once even after multiple reloads', async () => {
    const events: string[] = [];
    const runtime = await createRuntime(fixture.buildOptions(events));
    await runtime.extensions.reload('manual');
    await runtime.extensions.reload('manual');
    await runtime.close();
    const sessionStarts = events.filter((event) => event.startsWith('SessionStart:'));
    expect(sessionStarts).toHaveLength(1);
  });

  it('runs SessionEnd from the initial generation when no reload happened', async () => {
    const events: string[] = [];
    const runtime = await createRuntime(fixture.buildOptions(events));
    await runtime.close();
    expect(events.at(-1)).toBe('SessionEnd:g1');
  });

  it('treats close as idempotent and never runs SessionEnd twice', async () => {
    const events: string[] = [];
    const runtime = await createRuntime(fixture.buildOptions(events));
    await runtime.close();
    await runtime.close();
    const sessionEnds = events.filter((event) => event.startsWith('SessionEnd:'));
    expect(sessionEnds).toHaveLength(1);
  });

  it('caps the SessionEnd wait and still completes close', async () => {
    const events: string[] = [];
    const never: Promise<HookEventResult> = new Promise<HookEventResult>(() => {});
    const runtime = await createRuntime(
      fixture.buildOptions(
        events,
        async (event) => {
          // SessionStart resolves promptly; only SessionEnd hangs past the budget.
          if (event === 'SessionStart') return ALLOWED;
          return never;
        },
        { sessionEndTimeoutMs: 20 },
      ),
    );
    const started = Date.now();
    await runtime.close();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(2000);
    // The slow SessionEnd was abandoned; no event recorded.
    expect(events).toHaveLength(0);
  });
});
