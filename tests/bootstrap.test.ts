/**
 * createRuntime assembly and shutdown (SPEC §5.1; TASKS.md Task 16).
 *
 * Covers: async Runtime shape, fail-fast on a local LLM config error, single
 * MCP failure degrades to an error status rather than crashing startup, and the
 * idempotent close() path.
 *
 * The extension runtime is injected so these tests stay offline; the
 * {@link tests/extensions/session-lifecycle.test.ts} suite covers the
 * SessionStart/SessionEnd ordering against a fake generation counter.
 */
import { describe, expect, it } from 'vitest';
import type { HookEventResult } from '../src/core/tool-registry/types.js';
import type { HookEventResult as ExtensionHookEventResult } from '../src/extensions/hooks/types.js';
import { ConfigError } from '../src/llm/errors.js';
import {
  adaptHookRunner,
  createRuntime,
  type CreateRuntimeOptions,
  type Runtime,
  type SessionHookRunner,
} from '../src/bootstrap.js';
import type {
  ExtensionRuntime,
  ReloadResult,
  RuntimeGeneration,
  TurnLease,
} from '../src/extensions/types.js';
import type { ToolRegistryView } from '../src/core/tool-registry/index.js';
import type { LlmToolDefinition } from '../src/llm/types.js';
import type { ToolResult } from '../src/core/types.js';
import type { Logger } from '../src/lib/logger.js';
import type { CommandDefinition, CommandRegistryView } from '../src/extensions/commands/types.js';
import type { SkillRegistryView, SkillSummary } from '../src/extensions/skills/types.js';
import type { HookDefinition, HookRegistryView } from '../src/extensions/hooks/types.js';
import type { McpServerStatus } from '../src/extensions/mcp/manager.js';
import { createSessionExtensionController } from '../src/extensions/skills/session-state.js';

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

function emptyHookRegistry(): HookRegistryView {
  const empty: readonly HookDefinition[] = Object.freeze([]);
  return Object.freeze({ forEvent: () => empty, isEmpty: () => true });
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

const ALLOWED: HookEventResult = Object.freeze({ context: '', warnings: Object.freeze([]) });
const EXTENSION_ALLOWED: ExtensionHookEventResult = Object.freeze({
  context: '',
  warnings: Object.freeze([]),
});

/** A trivially-closeable fake runtime pinned to one generation. */
function fakeRuntime(generation: RuntimeGeneration): ExtensionRuntime {
  return {
    get currentGeneration(): RuntimeGeneration {
      return generation;
    },
    status: Object.freeze({ revision: 0, notices: Object.freeze([]) }),
    subscribe(): () => void {
      return () => undefined;
    },
    beginTurn(): TurnLease {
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
      return Object.freeze({
        generationId: generation.id,
        reloaded: false,
        pending: false,
        notices: Object.freeze([]),
      });
    },
    async close(): Promise<void> {
      // No real resources to release in the fake.
    },
  };
}

function stubGeneration(mcpStatuses: readonly McpServerStatus[] = []): RuntimeGeneration {
  return Object.freeze({
    id: 1,
    commands: emptyCommandRegistry(),
    skills: emptySkillRegistry(),
    tools: noopToolRegistry(),
    hooks: emptyHookRegistry(),
    mcpStatus: Object.freeze(mcpStatuses),
    mcpClientIds: Object.freeze({}) as Readonly<Record<string, unknown>>,
  });
}

interface FixtureOptions {
  readonly mcpStatuses?: readonly McpServerStatus[];
  /** Session-hook recorder; defaults to a silent allow. */
  readonly runSessionHook?: SessionHookRunner;
  readonly sessionEndTimeoutMs?: number;
}

/** Builds CreateRuntimeOptions with valid LLM env and an injected runtime. */
function buildOptions(overrides: FixtureOptions = {}): CreateRuntimeOptions {
  const logger: Logger = {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
  const generation = stubGeneration(overrides.mcpStatuses ?? []);
  return {
    env: { LLM_PROVIDER: 'anthropic', LLM_MODEL: 'fixture', LLM_API_KEY: 'test-key' },
    logger,
    cwd: process.cwd(),
    homeDir: process.cwd(),
    extensions: fakeRuntime(generation),
    runSessionHook: overrides.runSessionHook ?? (async () => ALLOWED),
    ...(overrides.sessionEndTimeoutMs !== undefined
      ? { sessionEndTimeoutMs: overrides.sessionEndTimeoutMs }
      : {}),
  };
}

describe('createRuntime — assembly', () => {
  it('returns a Promise resolving to a Runtime with the LLM and extension runtime wired', async () => {
    const runtime: Runtime = await createRuntime(buildOptions());
    expect(runtime.config.provider).toBe('anthropic');
    expect(runtime.config.model).toBe('fixture');
    expect(typeof runtime.llmClient.stream).toBe('function');
    expect(runtime.systemPrompt.length).toBeGreaterThan(0);
    expect(runtime.extensions).toBeDefined();
    expect(runtime.session.snapshot().activeSkillNames).toEqual([]);
    await runtime.close();
  });

  it('exposes the same injected session controller used by the TUI', async () => {
    const session = createSessionExtensionController();
    const runtime = await createRuntime({ ...buildOptions(), sessionController: session });

    expect(runtime.session).toBe(session);
    await runtime.close();
  });

  it('fails fast when the local LLM config is invalid', async () => {
    const options: CreateRuntimeOptions = {
      ...buildOptions(),
      env: { LLM_PROVIDER: 'anthropic' },
    };
    await expect(createRuntime(options)).rejects.toBeInstanceOf(ConfigError);
  });

  it('keeps startup running when a single MCP server reports an error status', async () => {
    const errorStatus: McpServerStatus = {
      id: 'broken',
      transport: 'stdio',
      state: 'error',
      toolCount: 0,
      toolNames: [],
      error: 'connect refused',
    };
    const runtime = await createRuntime(buildOptions({ mcpStatuses: [errorStatus] }));
    const statuses = runtime.extensions.currentGeneration.mcpStatus;
    expect(statuses.find((entry) => entry.id === 'broken')?.state).toBe('error');
    await runtime.close();
  });

  it('stores redacted SessionStart context in the extension session', async () => {
    let captured = '';
    const extensions = {
      ...fakeRuntime(stubGeneration()),
      appendSessionHookContext(context: string): void {
        captured = context;
      },
    } as ExtensionRuntime;
    const runtime = await createRuntime({
      ...buildOptions({
        runSessionHook: async (event) => ({
          context: event === 'SessionStart' ? 'token=session-secret' : '',
          warnings: Object.freeze([]),
        }),
      }),
      extensions,
    });

    expect(captured).toBe('token=[REDACTED]');
    await runtime.close();
  });
});

describe('createRuntime — close path', () => {
  it('closes the extension runtime exactly once on repeated close calls', async () => {
    let closeCalls = 0;
    const generation = stubGeneration();
    const runtime: ExtensionRuntime = {
      ...fakeRuntime(generation),
      async close(): Promise<void> {
        closeCalls += 1;
      },
    };
    const options: CreateRuntimeOptions = {
      ...buildOptions(),
      extensions: runtime,
    };
    const assembled = await createRuntime(options);
    await assembled.close();
    await assembled.close();
    expect(closeCalls).toBe(1);
  });

  it('runs SessionEnd against the active exit generation on close', async () => {
    const events: string[] = [];
    const options = buildOptions({
      runSessionHook: async (event, generationId) => {
        events.push(`${event}:g${generationId}`);
        return EXTENSION_ALLOWED;
      },
    });
    const runtime = await createRuntime(options);
    await runtime.close();
    expect(events.at(-1)).toBe('SessionEnd:g1');
  });

  it('aborts the actual SessionEnd runner when its budget expires', async () => {
    let observedAbort = false;
    const runtime = await createRuntime(
      buildOptions({
        sessionEndTimeoutMs: 20,
        runSessionHook: async (event, _generationId, abortSignal) => {
          if (event === 'SessionStart') return ALLOWED;
          return new Promise((resolve) => {
            abortSignal?.addEventListener(
              'abort',
              () => {
                observedAbort = true;
                resolve(ALLOWED);
              },
              { once: true },
            );
            setTimeout(() => resolve(ALLOWED), 100);
          });
        },
      }),
    );

    await runtime.close();
    expect(observedAbort).toBe(true);
  });
});

describe('adaptHookRunner', () => {
  it('forwards the tool AbortSignal to the extension Hook runner', async () => {
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    const adapted = adaptHookRunner({
      runEvent: async (_event, _payload, abortSignal) => {
        received = abortSignal;
        return EXTENSION_ALLOWED;
      },
    });

    await adapted.runEvent(
      'PreToolUse',
      { cwd: process.cwd(), toolName: 'Bash', input: { command: 'pwd' } },
      controller.signal,
    );

    expect(received).toBe(controller.signal);
  });
});
