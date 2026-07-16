/**
 * Async bootstrap: assemble and close the extension runtime (SPEC §5.1, §11;
 * TASKS.md Task 16).
 *
 * {@link createRuntime} is the single production entry point. It builds the LLM
 * client first (failing fast on a local config error), then the
 * {@link ExtensionRuntime} (a single MCP connection failure only forms an error
 * status, never crashing startup). SessionStart runs exactly once against the
 * initial generation; SessionEnd runs against the exit-time active generation
 * with a best-effort 5s timeout. {@link Runtime.close} tears down the watcher,
 * candidate reload, MCP clients and hooks exactly once.
 */
import { homedir } from 'node:os';
import process from 'node:process';
import { buildSystemPrompt, composeTurnContext } from './core/prompt/index.js';
import { ToolRegistryBuilder, type ToolRegistryView } from './core/tool-registry/index.js';
import type {
  HookEventResult as CoreHookEventResult,
  HookRunnerView as CoreHookRunnerView,
  Tool,
  ToolHookEvent,
} from './core/tool-registry/types.js';
import { loadExtensionConfig, type ExtensionConfigPaths } from './extensions/config/loader.js';
import { createExtensionWatcher, type ExtensionWatcher } from './extensions/config/watcher.js';
import { createCommandRegistry } from './extensions/commands/registry.js';
import { createHookRegistry } from './extensions/hooks/loader.js';
import {
  createHookRunner,
  type HookRunnerView as ExtensionHookRunnerView,
} from './extensions/hooks/runner.js';
import type { HookEvent, HookRegistryView } from './extensions/hooks/types.js';
import { createMcpManager } from './extensions/mcp/manager.js';
import { loadSkills } from './extensions/skills/loader.js';
import { createReadSkillResourceTool } from './extensions/skills/read-resource-tool.js';
import {
  createSessionExtensionController,
  type SessionExtensionController,
  type SessionExtensionState,
} from './extensions/skills/session-state.js';
import { createUseSkillTool } from './extensions/skills/use-skill-tool.js';
import type { SkillRegistryView } from './extensions/skills/types.js';
import { createExtensionRuntime } from './extensions/runtime.js';
import type { ExtensionRuntime, GenerationSnapshot, GenerationSource } from './extensions/types.js';
import type { Logger, LogLevel } from './lib/logger.js';
import { createLogger, redactSensitive } from './lib/logger.js';
import { loadLlmConfig } from './llm/config.js';
import { ConfigError } from './llm/errors.js';
import { createLlmClient } from './llm/factory.js';
import type { LlmClient, LlmConfig } from './llm/types.js';
import { createPermissionChecker } from './permissions/index.js';
import { registerBuiltinTools } from './tools/index.js';

/** Best-effort ceiling on the SessionEnd wait before the CLI abandons it. */
const DEFAULT_SESSION_END_TIMEOUT_MS = 5_000;

/**
 * Session-hook runner injection seam. Receives the lifecycle event and the live
 * generation id, returning the aggregated {@link HookEventResult}. Production
 * builds this from {@link createHookRunner}; tests inject a recorder so the
 * suite stays offline.
 */
export type SessionHookRunner = (
  event: HookEvent,
  generationId: number,
  abortSignal: AbortSignal,
) => Promise<CoreHookEventResult>;

/** The fully assembled runtime handed to the CLI entry point (SPEC §5.1). */
export interface Runtime {
  readonly config: LlmConfig;
  readonly llmClient: LlmClient;
  readonly extensions: ExtensionRuntime;
  /** Session-level Skill state shared by tools, prompt composition, and TUI commands. */
  readonly session: SessionExtensionController;
  readonly systemPrompt: string;
  /** Tears down watcher, candidate reload, MCP clients and hooks once. */
  close(): Promise<void>;
}

/** Inputs for {@link createRuntime}. Omit every field in production. */
export interface CreateRuntimeOptions {
  /** Process environment override (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Logger override; defaults to one built from `LOG_LEVEL`. */
  readonly logger?: Logger;
  /** Working directory override (defaults to `process.cwd()`). */
  readonly cwd?: string;
  /** User home directory override (defaults to `os.homedir()`). */
  readonly homeDir?: string;
  /**
   * Pre-built extension runtime. When set, the disk-based generation source is
   * skipped entirely — used by tests to drive the real assembly path offline.
   */
  readonly extensions?: ExtensionRuntime;
  /** Session controller paired with an injected extension runtime (tests/embedding). */
  readonly sessionController?: SessionExtensionController;
  /**
   * Session-hook runner. Defaults to a {@link createHookRunner} bound to the
   * current generation's hooks; tests inject a recorder.
   */
  readonly runSessionHook?: SessionHookRunner;
  /** SessionEnd best-effort timeout override (tests). */
  readonly sessionEndTimeoutMs?: number;
}

// ---------------------------------------------------------------------------
// M1 compatibility helper — exported for the existing M1 demo/perf suites that
// still call the synchronous assembler. Production must use {@link createRuntime}.
// ---------------------------------------------------------------------------

/** @deprecated Use {@link createRuntime} in production; retained for M1 tests. */
export interface M1Runtime {
  readonly config: LlmConfig;
  readonly llmClient: LlmClient;
  readonly toolRegistry: ToolRegistryView;
  readonly systemPrompt: string;
}

/** Validates the optional process log level. */
export function resolveLogLevel(value: string | undefined): LogLevel {
  const normalized = value?.trim().toLowerCase() || 'info';
  if (
    normalized === 'debug' ||
    normalized === 'info' ||
    normalized === 'warn' ||
    normalized === 'error'
  ) {
    return normalized;
  }
  throw new ConfigError('LOG_LEVEL must be debug, info, warn, or error');
}

/**
 * Synchronous M1 assembler (config + LlmClient + built-in tools).
 *
 * @deprecated Production uses {@link createRuntime}; this helper is kept for the
 * M1 demo and performance suites that do not exercise the extension runtime.
 */
export function createM1Runtime(
  env: NodeJS.ProcessEnv = process.env,
  logger: Logger = createLogger({ level: resolveLogLevel(env.LOG_LEVEL) }),
): M1Runtime {
  const config = loadLlmConfig(env);
  const builder = new ToolRegistryBuilder({ checkPermission: createPermissionChecker() });
  registerBuiltinTools(builder);
  const toolRegistry = builder.build();
  return {
    config,
    llmClient: createLlmClient(config, logger),
    toolRegistry,
    systemPrompt: buildSystemPrompt(),
  };
}

/**
 * Assembles the LLM client and the extension runtime, runs SessionStart once
 * against the initial generation, and returns a {@link Runtime}.
 *
 * Local LLM config errors fail fast before any extension is built; a single MCP
 * connection failure only surfaces as an error status and never crashes startup.
 */
export async function createRuntime(options?: CreateRuntimeOptions): Promise<Runtime> {
  const env = options?.env ?? process.env;
  const logger = options?.logger ?? createLogger({ level: resolveLogLevel(env.LOG_LEVEL) });
  const cwd = options?.cwd ?? process.cwd();
  const homeDir = options?.homeDir ?? homedir();

  const config = loadLlmConfig(env);
  const llmClient = createLlmClient(config, logger);

  const { extensions, watcher, session } =
    options?.extensions !== undefined
      ? {
          extensions: options.extensions,
          watcher: undefined as ExtensionWatcher | undefined,
          session: options.sessionController ?? createSessionExtensionController(),
        }
      : await buildExtensionRuntime(env, logger, cwd, homeDir);

  const sessionEndTimeoutMs = options?.sessionEndTimeoutMs ?? DEFAULT_SESSION_END_TIMEOUT_MS;
  const runtime = new RuntimeImpl(
    config,
    llmClient,
    extensions,
    session,
    buildSystemPrompt(),
    logger,
    cwd,
    env,
    watcher,
    options?.runSessionHook,
    sessionEndTimeoutMs,
  );
  await runtime.start();
  return runtime;
}

/** Concrete {@link Runtime} owning the session lifecycle and teardown. */
class RuntimeImpl implements Runtime {
  #closed = false;
  readonly #logger: Logger;
  readonly #watcher: ExtensionWatcher | undefined;
  readonly #runSessionHook: SessionHookRunner;
  readonly #sessionEndTimeoutMs: number;

  constructor(
    readonly config: LlmConfig,
    readonly llmClient: LlmClient,
    readonly extensions: ExtensionRuntime,
    readonly session: SessionExtensionController,
    readonly systemPrompt: string,
    logger: Logger,
    cwd: string,
    env: NodeJS.ProcessEnv,
    watcher: ExtensionWatcher | undefined,
    injectedRunner: SessionHookRunner | undefined,
    sessionEndTimeoutMs: number,
  ) {
    this.#logger = logger;
    this.#watcher = watcher;
    this.#runSessionHook = injectedRunner ?? defaultSessionHookRunner(this, logger, cwd, env);
    this.#sessionEndTimeoutMs = sessionEndTimeoutMs;
  }

  /** Runs SessionStart exactly once against the initial generation. */
  async start(): Promise<void> {
    const generation = this.extensions.currentGeneration;
    try {
      const result = await this.#runSessionHook(
        'SessionStart',
        generation.id,
        new AbortController().signal,
      );
      const context = redactSensitive(result.context);
      if (typeof context === 'string' && context.length > 0) {
        this.extensions.appendSessionHookContext?.(context);
      }
    } catch (error) {
      // SessionStart errors are best-effort (SPEC §11.3): log and continue.
      this.#logger.warn('SessionStart hook failed', { error: summarize(error) });
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#runSessionEnd();
    await this.#closeWatcher();
    try {
      await this.extensions.close();
    } catch (error) {
      this.#logger.warn('Extension runtime close failed', { error: summarize(error) });
    }
  }

  /** Cancels the file watcher; best-effort and never throws. */
  async #closeWatcher(): Promise<void> {
    if (this.#watcher === undefined) return;
    try {
      await this.#watcher.close();
    } catch (error) {
      this.#logger.warn('Extension watcher close failed', { error: summarize(error) });
    }
  }

  /** Runs SessionEnd against the active generation with a best-effort timeout. */
  async #runSessionEnd(): Promise<void> {
    const generation = this.extensions.currentGeneration;
    const controller = new AbortController();
    try {
      await withTimeout(
        this.#runSessionHook('SessionEnd', generation.id, controller.signal),
        this.#sessionEndTimeoutMs,
        () => controller.abort(new Error('SessionEnd timed out')),
      );
    } catch (error) {
      this.#logger.warn('SessionEnd hook failed or timed out', { error: summarize(error) });
    }
  }
}

/**
 * Builds the production {@link ExtensionRuntime} from on-disk config, wiring
 * commands, skills, hooks and the MCP manager into a generation source and
 * attaching the file watcher's reload path.
 */
async function buildExtensionRuntime(
  env: NodeJS.ProcessEnv,
  logger: Logger,
  cwd: string,
  homeDir: string,
): Promise<{
  readonly extensions: ExtensionRuntime;
  readonly watcher: ExtensionWatcher | undefined;
  readonly session: SessionExtensionController;
}> {
  const paths = resolveConfigPaths(homeDir, cwd);
  const session = createSessionExtensionController();

  const source = createDiskGenerationSource(paths, env, logger);
  const runtime = await createExtensionRuntime({
    source,
    logger,
    buildGenerationView: (input) =>
      buildGenerationToolView(input.mcpTools, input.skills, input.hooks, session),
    composeExtensionContext: (skills) => composeTurnContext(skills, session.snapshot()),
    sessionState: toSessionController(session),
    buildHookRunner: (snapshot) => buildGenerationHookRunner(snapshot.hooks, cwd, env),
  });

  // Attach the file watcher to the same reload entry point the `/mcp reload`
  // command uses (SPEC §7). Watcher errors are logged so startup still succeeds.
  const watcher = await attachWatcher(paths, runtime, logger);
  return { extensions: runtime, watcher, session };
}

/** Starts the config watcher; returns the handle (undefined on failure). */
async function attachWatcher(
  paths: ExtensionConfigPaths,
  runtime: ExtensionRuntime,
  logger: Logger,
): Promise<ExtensionWatcher | undefined> {
  try {
    return await createExtensionWatcher({
      paths,
      reload: async (reason) => {
        await runtime.reload(reason);
      },
      logger,
    });
  } catch (error) {
    logger.warn('Extension watcher failed to start', { error: summarize(error) });
    return undefined;
  }
}

/** Resolves the two-level extension config paths from home and workspace. */
function resolveConfigPaths(homeDir: string, cwd: string): ExtensionConfigPaths {
  const userRoot = joinPath(homeDir, '.contextweft');
  const projectRoot = joinPath(cwd, '.contextweft');
  return Object.freeze({
    userSettings: joinPath(userRoot, 'settings.json'),
    projectSettings: joinPath(projectRoot, 'settings.json'),
    userCommands: joinPath(userRoot, 'commands'),
    projectCommands: joinPath(projectRoot, 'commands'),
    userSkills: joinPath(userRoot, 'skills'),
    projectSkills: joinPath(projectRoot, 'skills'),
  });
}

/** Joins two path segments portably without depending on a path polyfill. */
function joinPath(parent: string, child: string): string {
  const sep = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
  if (parent.endsWith(sep)) return `${parent}${child}`;
  return `${parent}${sep}${child}`;
}

/**
 * Creates the production {@link GenerationSource} backed by the filesystem.
 *
 * Each {@link GenerationSource.load} re-reads config, commands, skills and
 * hooks and opens every enabled MCP server. Local config validation errors fail
 * the candidate (and thus the initial generation); a single MCP connect failure
 * degrades to an `error` status for that server.
 */
function createDiskGenerationSource(
  paths: ExtensionConfigPaths,
  env: NodeJS.ProcessEnv,
  logger: Logger,
): GenerationSource {
  let reusableMcp: Awaited<ReturnType<typeof createMcpManager>> | undefined;
  return {
    async load(): Promise<GenerationSnapshot> {
      const resolved = await loadExtensionConfig({ paths });
      const config = resolved.config;
      const [commands, skills] = await Promise.all([
        createCommandRegistry({
          userCommands: paths.userCommands,
          projectCommands: paths.projectCommands,
          allowCommandOverrides: config.allowCommandOverrides,
        }),
        loadSkills({
          userSkills: paths.userSkills,
          projectSkills: paths.projectSkills,
        }),
      ]);
      const hooks = createHookRegistry(config.hooks);
      const mcp = await createMcpManager(
        config.mcpServers,
        { logger, env },
        { ...(reusableMcp !== undefined ? { reuseFrom: reusableMcp } : {}) },
      );
      reusableMcp = mcp;
      return Object.freeze({
        commands,
        skills,
        hooks,
        mcp,
        mcpTools: mcp.tools(),
        mcpClientIds: mcp.clientIds,
      });
    },
  };
}

/**
 * Builds the immutable tool view for one generation: built-in tools plus the
 * UseSkill / ReadSkillResource skill tools plus the filtered MCP tools, with
 * the generation's Hook runner injected into the execution pipeline.
 */
function buildGenerationToolView(
  mcpTools: readonly Tool[],
  skills: SkillRegistryView,
  hooks: CoreHookRunnerView | undefined,
  session: SessionExtensionController,
): ToolRegistryView {
  const builder = new ToolRegistryBuilder({
    checkPermission: createPermissionChecker(),
    ...(hooks !== undefined ? { hooks } : {}),
  });
  registerBuiltinTools(builder);
  builder.add(createUseSkillTool({ registry: skills, session }));
  builder.add(createReadSkillResourceTool({ registry: skills, session }));
  for (const tool of mcpTools) builder.add(tool);
  return builder.build();
}

/**
 * Builds the Hook runner bound to one generation's hook registry, adapted to the
 * {@link CoreHookRunnerView} contract the tool pipeline consumes.
 *
 * The extensions runner returns its own {@link HookEventResult} whose `error`
 * carries a full {@link HookExecutionError}; the core contract only needs the
 * redacted `{ hookId, message }` projection, so this adapter narrows the result.
 */
function buildGenerationHookRunner(
  hooks: HookRegistryView,
  cwd: string,
  env: NodeJS.ProcessEnv,
): CoreHookRunnerView | undefined {
  if (hooks.isEmpty()) return undefined;
  const runner = createHookRunner(hooks, { cwd, env, abortSignal: new AbortController().signal });
  return adaptHookRunner(runner);
}

/** Narrows an extensions Hook runner to the core tool-pipeline contract. */
export function adaptHookRunner(runner: ExtensionHookRunnerView): CoreHookRunnerView {
  const runEvent = (
    event: ToolHookEvent,
    payload: { readonly cwd: string; readonly toolName: string; readonly input: unknown },
    abortSignal?: AbortSignal,
  ): Promise<CoreHookEventResult> =>
    runner.runEvent(event, payload, abortSignal).then(toCoreHookResult);
  return Object.freeze({ runEvent });
}

/** Projects an extensions Hook result into the core result shape. */
function toCoreHookResult(result: {
  readonly context: string;
  readonly blocked?: { readonly reason: string };
  readonly error?: { readonly hookId: string; readonly message: string };
  readonly warnings: readonly string[];
}): CoreHookEventResult {
  return Object.freeze({
    context: result.context,
    ...(result.blocked !== undefined ? { blocked: result.blocked } : {}),
    ...(result.error !== undefined
      ? { error: { hookId: result.error.hookId, message: result.error.message } }
      : {}),
    warnings: result.warnings,
  });
}

/** Adapts the session controller to the runtime's narrow controller view. */
function toSessionController(session: SessionExtensionController): {
  snapshot(): SessionExtensionState;
  replace(state: SessionExtensionState): void;
} {
  return { snapshot: () => session.snapshot(), replace: (state) => session.replace(state) };
}

// ---------------------------------------------------------------------------
// Session hook execution — SessionStart/SessionEnd run outside the tool
// pipeline against the current generation's hooks.
// ---------------------------------------------------------------------------

/**
 * Builds the default session-hook runner that executes SessionStart/SessionEnd
 * through {@link createHookRunner} bound to the live generation's hooks.
 */
function defaultSessionHookRunner(
  runtime: { readonly extensions: ExtensionRuntime },
  logger: Logger,
  cwd: string,
  env: NodeJS.ProcessEnv,
): SessionHookRunner {
  return async (
    event: HookEvent,
    generationId: number,
    abortSignal: AbortSignal,
  ): Promise<CoreHookEventResult> => {
    const generation = runtime.extensions.currentGeneration;
    if (generation.id !== generationId) {
      return emptyHookResult();
    }
    const hooks = generation.hooks;
    if (hooks.isEmpty()) return emptyHookResult();
    const runner = createHookRunner(hooks, {
      cwd,
      env,
      abortSignal,
    });
    return runSessionEvent(runner, event, logger, cwd);
  };
}

/** A frozen, warning-free Hook result. */
function emptyHookResult(): CoreHookEventResult {
  return Object.freeze({ context: '', warnings: Object.freeze([]) });
}

/** Runs one session event through the runner, downgrading errors to warnings. */
async function runSessionEvent(
  runner: ExtensionHookRunnerView,
  event: HookEvent,
  logger: Logger,
  cwd: string,
): Promise<CoreHookEventResult> {
  try {
    const result = await runner.runEvent(event, { cwd });
    return toCoreHookResult(result);
  } catch (error) {
    logger.warn('Session hook execution failed', { event, error: summarize(error) });
    return Object.freeze({
      context: '',
      warnings: Object.freeze(['session hook failed']),
    });
  }
}

// ---------------------------------------------------------------------------
// Small async + error helpers.
// ---------------------------------------------------------------------------

/** Races a promise against a timeout, rejecting on expiry. */
function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T> {
  if (timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Reduces an unknown error to a short, redacted message. */
function summarize(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
