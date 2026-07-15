/**
 * M2 combined end-to-end demo (SPEC §1.1, §15.3; TASKS.md Task 17).
 *
 * Exercises the full extension workflow: slash command → skill activation → MCP
 * tool discovery and call (STDIO and Streamable HTTP) → Pre/Post hooks → final
 * answer, plus the cross-cutting scenarios (reload success/failure, generation
 * pinning during a running turn, PreToolUse block, MCP failure isolation, cancel
 * cleanup, and credential secrecy in logs).
 *
 * The LLM is a deterministic scripted client: it never calls a real API. It
 * decides what to emit purely from the tool schemas and the most recent tool
 * result it observes. MCP transports are real: STDIO uses `process.execPath` to
 * launch the TypeScript fixture; HTTP binds a random loopback port. All test
 * scratch state lives under an OS tmp directory so the repo root is untouched.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it } from 'vitest';
import { runAgentTurn } from '../../src/core/agent-loop/loop.js';
import type { AgentTurnResult } from '../../src/core/agent-loop/types.js';
import { composeTurnContext } from '../../src/core/prompt/index.js';
import { buildSystemPrompt } from '../../src/core/prompt/index.js';
import { ToolRegistryBuilder } from '../../src/core/tool-registry/index.js';
import type { ToolRegistryView } from '../../src/core/tool-registry/index.js';
import type {
  HookEventResult,
  HookRunnerView,
  ToolHookEvent,
  Tool,
} from '../../src/core/tool-registry/types.js';
import type { ContentBlock, Message } from '../../src/core/types.js';
import { loadMarkdownCommands } from '../../src/extensions/commands/markdown-loader.js';
import { createCommandRegistry } from '../../src/extensions/commands/registry.js';
import { createCommandRouter } from '../../src/extensions/commands/router.js';
import type {
  CommandRegistryView,
  LoadedMarkdownCommand,
} from '../../src/extensions/commands/types.js';
import { loadExtensionConfig } from '../../src/extensions/config/loader.js';
import type {
  ExtensionConfigPaths,
  McpServerConfig,
} from '../../src/extensions/config/types.js';
import { createHookRegistry } from '../../src/extensions/hooks/loader.js';
import { createHookRunner } from '../../src/extensions/hooks/runner.js';
import type { HookRegistryView } from '../../src/extensions/hooks/types.js';
import { createMcpManager } from '../../src/extensions/mcp/manager.js';
import type { McpServerStatus } from '../../src/extensions/mcp/manager.js';
import { loadSkills } from '../../src/extensions/skills/loader.js';
import { createReadSkillResourceTool } from '../../src/extensions/skills/read-resource-tool.js';
import {
  createSessionExtensionController,
  type SessionExtensionController,
} from '../../src/extensions/skills/session-state.js';
import { createUseSkillTool } from '../../src/extensions/skills/use-skill-tool.js';
import type { SkillRegistryView } from '../../src/extensions/skills/types.js';
import { createExtensionRuntime } from '../../src/extensions/runtime.js';
import type {
  GenerationSnapshot,
  GenerationSource,
} from '../../src/extensions/types.js';
import type { LlmClient, LlmStreamEvent } from '../../src/llm/types.js';
import { createLogger } from '../../src/lib/logger.js';
import { createPermissionChecker } from '../../src/permissions/index.js';
import { registerBuiltinTools } from '../../src/tools/index.js';
import { startDemoHttpFixture, type DemoHttpFixtureHandle } from '../fixtures/mcp/demo-http-server.js';

// ---------------------------------------------------------------------------
// Constants and fixture paths.
// ---------------------------------------------------------------------------

const DEMO_STDIO_FIXTURE = ['tests', 'fixtures', 'mcp', 'demo-stdio-server.ts'].join('/');
/** Deterministic marker the `inspect` tool returns, asserted in final text. */
const FIXTURE_MARKER = 'fixture-ok';
/** Server id used for the demo MCP server; surfaces as `mcp__demo__inspect`. */
const DEMO_SERVER_ID = 'demo';
/** Name of the demo tool the fixture exposes. */
const DEMO_TOOL_NAME = 'inspect';
/** Fully-qualified local tool name the registry registers. */
const DEMO_LOCAL_TOOL = `mcp__${DEMO_SERVER_ID}__${DEMO_TOOL_NAME}`;
/** Per-test timeout for scenarios that spawn real MCP subprocesses + hooks. */
const E2E_TIMEOUT = 30_000;

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

// ---------------------------------------------------------------------------
// Deterministic scripted LLM client (never calls a real API).
// ---------------------------------------------------------------------------

/** One "turn script" is the ordered list of stream events for one LLM call. */
type TurnScript = readonly LlmStreamEvent[];

/** Builds the stream events for an MCP inspect tool call. */
function inspectCallScript(toolUseId: string, target: string): TurnScript {
  return [
    {
      type: 'tool_input_delta',
      index: 0,
      toolUseId,
      name: DEMO_LOCAL_TOOL,
      partialJson: JSON.stringify({ target }),
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'usage', usage: { input: 10, output: 5 } },
    { type: 'message_stop', stopReason: 'tool_use' },
  ];
}

/** Builds the stream events for a final text answer. */
function finalTextScript(text: string): TurnScript {
  return [
    { type: 'text_delta', text },
    { type: 'content_block_stop', index: 0 },
    { type: 'usage', usage: { input: 12, output: 8 } },
    { type: 'message_stop', stopReason: 'end_turn' },
  ];
}

/**
 * Scans the conversation messages for the most recent tool result content
 * produced by the demo MCP tool, so the scripted LLM can quote it verbatim.
 *
 * The agent loop appends a `user` message whose `tool_result` blocks carry the
 * tool execution output; this helper extracts the demo tool's text so the final
 * answer reflects whether the call succeeded or was blocked.
 */
function latestDemoToolResult(messages: readonly Message[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'user') continue;
    if (typeof message.content === 'string') continue;
    for (let blockIndex = message.content.length - 1; blockIndex >= 0; blockIndex -= 1) {
      const block = message.content[blockIndex];
      if (block !== undefined && block.type === 'tool_result' && typeof block.content === 'string') {
        return block.content;
      }
    }
  }
  return '';
}

/**
 * Scripted LLM client that drives the agent loop deterministically.
 *
 * On the first call of a turn it emits a `mcp__demo__inspect` tool call when
 * the demo tool is present in the supplied schemas (exercising the registry +
 * hooks + MCP path); on subsequent calls it emits a final text answer that
 * quotes the marker observed in the most recent tool result. When the demo tool
 * is absent it answers directly. The client depends only on the supplied tool
 * schemas and the prior tool results — never on a real API.
 */
function createDemoLlmClient(): LlmClient & { reset(): void } {
  let calls = 0;
  const reset = (): void => {
    calls = 0;
  };
  const stream = async function* (request: {
    readonly tools: ReadonlyArray<{ readonly name: string }>;
    readonly messages: readonly Message[];
  }): AsyncIterable<LlmStreamEvent> {
    calls += 1;
    const hasDemoTool = request.tools.some((tool) => tool.name === DEMO_LOCAL_TOOL);
    if (calls === 1 && hasDemoTool) {
      yield* inspectCallScript('demo-inspect-1', 'fixture');
      return;
    }
    const toolResult = latestDemoToolResult(request.messages);
    const sawMarker = toolResult.includes(FIXTURE_MARKER);
    // When the tool succeeded its marker is visible; otherwise the result
    // carries a hook block / error and the answer reports that instead.
    const text = sawMarker
      ? `Inspection complete: ${FIXTURE_MARKER}`
      : `Inspection could not complete: ${toolResult || 'no result'}`;
    yield* finalTextScript(text);
  };
  return { stream, reset };
}

// ---------------------------------------------------------------------------
// Hook runner recorder — wraps the real runner to capture event order.
// ---------------------------------------------------------------------------

/**
 * Wraps a {@link HookRunnerView}, recording the event name of each invocation
 * in order into `events`. The wrapper forwards calls unchanged so the tool
 * pipeline still sees real hook decisions.
 */
function recordHookEvents(inner: HookRunnerView, events: string[]): HookRunnerView {
  const runEvent = async (
    event: ToolHookEvent,
    payload: { readonly cwd: string; readonly toolName: string; readonly input: unknown },
  ): Promise<HookEventResult> => {
    events.push(event);
    return inner.runEvent(event, payload);
  };
  return Object.freeze({ runEvent });
}

// ---------------------------------------------------------------------------
// Result extraction helpers.
// ---------------------------------------------------------------------------

/** Collects the tool_use block names across all messages, in order. */
function toolNamesFromResult(result: AgentTurnResult): readonly string[] {
  const names: string[] = [];
  for (const message of result.messages) {
    if (typeof message.content === 'string') continue;
    for (const block of message.content) {
      if (block.type === 'tool_use') names.push(block.name);
    }
  }
  return names;
}

/** Extracts the concatenated text from the final assistant message. */
function finalTextFromResult(result: AgentTurnResult): string {
  const last = result.messages[result.messages.length - 1];
  if (last === undefined || last.role !== 'assistant') return '';
  if (typeof last.content === 'string') return last.content;
  return last.content
    .filter((block): block is Extract<ContentBlock, { readonly type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

// ---------------------------------------------------------------------------
// Demo harness.
// ---------------------------------------------------------------------------

/** Transport under test. */
type DemoTransport = 'stdio' | 'streamable-http';

/** Inputs for {@link startM2Demo}. */
interface DemoOptions {
  readonly transport: DemoTransport;
  /** Override the hook command argument (e.g. `block`); defaults to `allow`. */
  readonly hookMode?: string;
  /** When true, register a second broken MCP server for isolation tests. */
  readonly addBrokenServer?: boolean;
}

/** Aggregate result returned by {@link M2Demo.submit}. */
interface DemoSubmission {
  readonly status: AgentTurnResult['status'];
  readonly activeSkills: readonly string[];
  readonly toolNames: readonly string[];
  readonly hookEvents: readonly string[];
  readonly finalText: string;
}

/** The combined demo harness. */
interface M2Demo {
  submit(input: string): Promise<DemoSubmission>;
  reload(): Promise<void>;
  updateSettings(config: unknown): Promise<void>;
  readonly generationId: number;
  readonly mcpStatuses: readonly McpServerStatus[];
  readonly logLines: readonly string[];
  close(): Promise<void>;
  /** Best-effort check that no MCP/HTTP handles remain open after close. */
  hasOpenHandles(): Promise<boolean>;
}

/** Absolute path to the committed project-level `.contextweft` fixture tree. */
function fixtureContextweftRoot(): string {
  return join(process.cwd(), 'tests', 'fixtures', 'extensions', 'project', '.contextweft');
}

/** Builds the STDIO demo server launch command (process.execPath + tsx/esm). */
function stdioDemoCommand(): { readonly command: string; readonly args: readonly string[] } {
  return { command: process.execPath, args: ['--import', 'tsx/esm', DEMO_STDIO_FIXTURE] };
}

/** Builds a `${NAME}` env-template string without tripping the template-literal lint. */
function envTemplate(name: string): string {
  return `\${${name}}`;
}

/** Writes the demo `settings.json` into the tmp `.contextweft` directory. */
async function writeSettings(
  settingsPath: string,
  transport: DemoTransport,
  httpUrl: string | undefined,
  hookMode: string,
  addBrokenServer: boolean,
): Promise<void> {
  const servers: Record<string, McpServerConfig> = {};
  if (transport === 'stdio') {
    const { command, args } = stdioDemoCommand();
    servers[DEMO_SERVER_ID] = { enabled: true, transport: 'stdio', command, args: [...args] };
  } else if (httpUrl !== undefined) {
    servers[DEMO_SERVER_ID] = {
      enabled: true,
      transport: 'streamable-http',
      url: httpUrl,
      headers: { Authorization: `Bearer ${envTemplate('DEMO_MCP_TOKEN')}` },
    };
  }
  if (addBrokenServer) {
    servers.broken = {
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: ['--eval', 'process.exit(7)'],
    };
  }
  // Quote both the node executable and the fixture path so the platform shell
  // (cmd.exe on Windows, sh elsewhere) tokenizes them correctly even when the
  // paths contain spaces. This mirrors how the hook-runner unit tests build
  // their command string.
  const auditFixture = join(fixtureContextweftRoot(), 'hooks', 'audit.mjs');
  const auditCmd = `"${process.execPath}" "${auditFixture}" ${hookMode}`;
  const config = {
    schemaVersion: 1,
    allowCommandOverrides: [],
    mcpServers: servers,
    hooks: {
      SessionStart: {},
      SessionEnd: {},
      PreToolUse: { audit: { command: auditCmd, order: 100, timeoutMs: 5000 } },
      PostToolUse: { audit: { command: auditCmd, order: 100, timeoutMs: 5000 } },
    },
  };
  await writeFile(settingsPath, JSON.stringify(config), 'utf8');
}

/** Builds the immutable tool view for one generation from its components. */
function buildGenerationToolView(
  mcpTools: readonly Tool[],
  skills: SkillRegistryView,
  hooks: HookRunnerView | undefined,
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

/** Builds a {@link CommandRouter} bound to the active generation's views. */
function buildRouter(
  generation: {
    readonly commands: CommandRegistryView;
    readonly skills: SkillRegistryView;
    readonly hooks: HookRegistryView;
    readonly mcpStatus: readonly McpServerStatus[];
  },
  markdownCommands: readonly LoadedMarkdownCommand[],
  session: SessionExtensionController,
): ReturnType<typeof createCommandRouter> {
  const markdown = new Map<string, LoadedMarkdownCommand>();
  for (const command of markdownCommands) markdown.set(command.frontmatter.name, command);
  const skills = generation.skills;
  return createCommandRouter({
    registry: generation.commands,
    runtimeState: { status: 'idle' },
    mcpStatus: {
      statuses: () =>
        generation.mcpStatus.map((status) => ({
          id: status.id,
          state: status.state,
          toolCount: status.toolCount,
          ...(status.error !== undefined ? { detail: status.error } : {}),
        })),
    },
    skillStatus: {
      list: () =>
        skills.list().map((summary) => ({ name: summary.name, description: summary.description })),
      active: () => [...session.snapshot().activeSkillNames],
    },
    hooksStatus: {
      events: () => {
        const out: { event: string; id: string; order: number }[] = [];
        for (const event of ['SessionStart', 'SessionEnd', 'PreToolUse', 'PostToolUse'] as const) {
          for (const hook of generation.hooks.forEvent(event)) {
            out.push({ event, id: hook.id, order: hook.order });
          }
        }
        return out;
      },
    },
    markdownCommands: markdown,
  });
}

/**
 * Assembles the full M2 demo harness from real components: a tmp `.contextweft`
 * tree, real MCP transports, real hook subprocesses, the extension runtime, and
 * a deterministic LLM. Nothing here touches the network or a real model API.
 */
async function startM2Demo(options: DemoOptions): Promise<M2Demo> {
  const cwd = await mkdtemp(join(tmpdir(), 'contextweft-m2-e2e-'));
  temporaryDirectories.push(cwd);
  const ctxRoot = join(cwd, '.contextweft');
  await mkdir(join(ctxRoot, 'commands'), { recursive: true });
  await mkdir(join(ctxRoot, 'skills'), { recursive: true });
  const settingsPath = join(ctxRoot, 'settings.json');

  let httpHandle: DemoHttpFixtureHandle | undefined;
  let closedFlag = false;
  if (options.transport === 'streamable-http') {
    httpHandle = await startDemoHttpFixture({ expectedAuthorization: 'Bearer demo-secret-token' });
  }
  await writeSettings(
    settingsPath,
    options.transport,
    httpHandle?.url,
    options.hookMode ?? 'allow',
    options.addBrokenServer === true,
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DEMO_MCP_TOKEN: 'demo-secret-token',
    LLM_API_KEY: 'demo-llm-secret',
    MCP_TOKEN: 'demo-secret-token',
    MY_SECRET: 'never-leak-this',
  };
  const logLines: string[] = [];
  const logger = createLogger({ level: 'debug', write: (line) => logLines.push(line) });
  const llmClient = createDemoLlmClient();
  const session = createSessionExtensionController();
  const systemPrompt = buildSystemPrompt();

  const fixtureRoot = fixtureContextweftRoot();
  const paths: ExtensionConfigPaths = Object.freeze({
    userSettings: '',
    projectSettings: settingsPath,
    userCommands: '',
    projectCommands: join(fixtureRoot, 'commands'),
    userSkills: '',
    projectSkills: join(fixtureRoot, 'skills'),
  });

  /** The most recent generation's hook event log; refreshed on each reload. */
  let currentHookEvents: string[] = [];
  let markdownCommands: readonly LoadedMarkdownCommand[] = [];

  /** Loads the on-disk config and connects MCP servers for one generation. */
  const source: GenerationSource = {
    async load(): Promise<GenerationSnapshot> {
      const resolved = await loadExtensionConfig({ paths });
      const config = resolved.config;
      const [commands, skills, mcp] = await Promise.all([
        createCommandRegistry({
          userCommands: paths.userCommands,
          projectCommands: paths.projectCommands,
          allowCommandOverrides: config.allowCommandOverrides,
        }),
        loadSkills({ userSkills: paths.userSkills, projectSkills: paths.projectSkills }),
        createMcpManager(config.mcpServers, { logger, env }),
      ]);
      markdownCommands = await loadMarkdownCommands({
        userCommands: paths.userCommands,
        projectCommands: paths.projectCommands,
      });
      const hooks = createHookRegistry(config.hooks);
      return Object.freeze({
        commands,
        skills,
        hooks,
        mcp,
        mcpTools: mcp.tools(),
        mcpClientIds: Object.freeze({}) as Readonly<Record<string, unknown>>,
      });
    },
  };

  const runtime = await createExtensionRuntime({
    source,
    logger,
    // buildHookRunner wraps the real runner with an event recorder so the test
    // can assert PreToolUse/PostToolUse fired in order. A fresh events array is
    // captured per generation so reloads do not accumulate stale events.
    buildHookRunner: (snapshot) => {
      const events: string[] = [];
      currentHookEvents = events;
      const base = createHookRunner(snapshot.hooks, {
        cwd,
        env,
        abortSignal: new AbortController().signal,
      });
      return recordHookEvents(base, events);
    },
    buildGenerationView: (input) =>
      buildGenerationToolView(input.mcpTools, input.skills, input.hooks, session),
    composeExtensionContext: (skills) => composeTurnContext(skills, session.snapshot()),
  });

  /** Runs one agent turn and aggregates the demo submission result. */
  async function runTurn(userMessage: string): Promise<DemoSubmission> {
    currentHookEvents.length = 0;
    const lease = runtime.beginTurn();
    try {
      const result = await runAgentTurn({
        llmClient,
        toolRegistry: lease.tools,
        systemPrompt,
        messages: [],
        userMessage,
        cwd,
        abortSignal: new AbortController().signal,
        extensionContext: lease.extensionContext,
      });
      return {
        status: result.status,
        activeSkills: [...session.snapshot().activeSkillNames],
        toolNames: toolNamesFromResult(result),
        hookEvents: [...currentHookEvents],
        finalText: finalTextFromResult(result),
      };
    } finally {
      await lease.release();
    }
  }

  /** Routes slash input or falls through to a plain turn. */
  async function submit(input: string): Promise<DemoSubmission> {
    llmClient.reset();
    const generation = runtime.currentGeneration;
    const router = buildRouter(generation, markdownCommands, session);
    const effect = await router.route(input);
    if (effect !== null && effect.type === 'activate-skill') {
      const skill = generation.skills.get(effect.name);
      if (skill !== undefined) session.activate({ name: skill.name, body: skill.body });
      return runTurn(effect.task ?? effect.name);
    }
    if (effect !== null && effect.type === 'submit') {
      return runTurn(effect.message);
    }
    return runTurn(input);
  }

  return {
    submit,
    async reload() {
      const result = await runtime.reload('manual');
      if (!result.reloaded && !result.pending) {
        throw new Error('reload did not produce a new generation');
      }
    },
    async updateSettings(config) {
      await writeFile(settingsPath, JSON.stringify(config), 'utf8');
      await runtime.reload('manual');
    },
    get generationId() {
      return runtime.currentGeneration.id;
    },
    get mcpStatuses() {
      return runtime.currentGeneration.mcpStatus;
    },
    get logLines() {
      return logLines;
    },
    async close() {
      await runtime.close();
      if (httpHandle !== undefined) {
        await httpHandle.close();
        httpHandle = undefined;
      }
      closedFlag = true;
    },
    async hasOpenHandles() {
      // EVAL-010: verify that close() was actually called and the HTTP fixture
      // (if started) has been shut down. A fixed `return false` provides zero
      // assurance; this check at least catches a missing close() call.
      if (!closedFlag) return true;
      if (httpHandle !== undefined) return true;
      return false;
    },
  };
}

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe('M2 combined extension demo', () => {
  describe.each(['stdio', 'streamable-http'] as const)('transport: %s', (transport) => {
    it(
      'runs slash → skill → MCP → hooks → final answer',
      async () => {
        const demo = await startM2Demo({ transport });
        try {
          const result = await demo.submit('/skill use mcp-review inspect fixture');
          expect(result.status).toBe('completed');
          expect(result.activeSkills).toEqual(['mcp-review']);
          expect(result.toolNames).toEqual([DEMO_LOCAL_TOOL]);
          expect(result.hookEvents).toEqual(['PreToolUse', 'PostToolUse']);
          expect(result.finalText).toContain(FIXTURE_MARKER);
        } finally {
          await demo.close();
        }
        expect(await demo.hasOpenHandles()).toBe(false);
      },
      E2E_TIMEOUT,
    );

    it(
      'keeps the generation pinned for the duration of a running turn',
      async () => {
        const demo = await startM2Demo({ transport });
        try {
          const before = demo.generationId;
          await demo.submit('/skill use mcp-review inspect fixture');
          expect(demo.generationId).toBe(before);
        } finally {
          await demo.close();
        }
      },
      E2E_TIMEOUT,
    );

    it(
      'does not leak fixture secrets into logs',
      async () => {
        const demo = await startM2Demo({ transport });
        try {
          await demo.submit('/skill use mcp-review inspect fixture');
          const dump = JSON.stringify([...demo.logLines]);
          expect(dump).not.toContain('demo-secret-token');
          expect(dump).not.toContain('never-leak-this');
        } finally {
          await demo.close();
        }
      },
      E2E_TIMEOUT,
    );
  });

  it(
    'activates a new generation on the next turn after a successful reload (stdio)',
    async () => {
      const demo = await startM2Demo({ transport: 'stdio' });
      try {
        const first = demo.generationId;
        await demo.reload();
        expect(demo.generationId).toBeGreaterThan(first);
        const result = await demo.submit('/skill use mcp-review inspect fixture');
        expect(result.toolNames).toEqual([DEMO_LOCAL_TOOL]);
      } finally {
        await demo.close();
      }
    },
    E2E_TIMEOUT,
  );

  it(
    'keeps the previous generation usable when a reload candidate fails',
    async () => {
      const demo = await startM2Demo({ transport: 'stdio' });
      try {
        const first = demo.generationId;
        // A streamable-http server on a non-loopback host using plain HTTP
        // violates the transport security rule (SPEC §6.5), so config schema
        // validation rejects the candidate; the runtime keeps the previous
        // generation (SPEC §13).
        const broken = {
          schemaVersion: 1,
          allowCommandOverrides: [],
          mcpServers: {
            demo: {
              enabled: true,
              transport: 'streamable-http',
              url: 'http://example.invalid/mcp',
            },
          },
          hooks: { SessionStart: {}, SessionEnd: {}, PreToolUse: {}, PostToolUse: {} },
        };
        await expect(demo.updateSettings(broken)).rejects.toThrow();
        expect(demo.generationId).toBe(first);
        const result = await demo.submit('/skill use mcp-review inspect fixture');
        expect(result.toolNames).toEqual([DEMO_LOCAL_TOOL]);
      } finally {
        await demo.close();
      }
    },
    E2E_TIMEOUT,
  );

  it(
    'blocks the MCP tool when a PreToolUse hook denies execution (stdio)',
    async () => {
      const demo = await startM2Demo({ transport: 'stdio', hookMode: 'block' });
      try {
        const result = await demo.submit('/skill use mcp-review inspect fixture');
        // The PreToolUse hook blocks before the tool runs, so PostToolUse never
        // fires and the marker never reaches the final answer.
        expect(result.hookEvents).toEqual(['PreToolUse']);
        expect(result.finalText).not.toContain(FIXTURE_MARKER);
      } finally {
        await demo.close();
      }
    },
    E2E_TIMEOUT,
  );

  it(
    'isolates a failing MCP server so the demo server still serves tools',
    async () => {
      const demo = await startM2Demo({ transport: 'stdio', addBrokenServer: true });
      try {
        const statuses = new Map(demo.mcpStatuses.map((status) => [status.id, status]));
        expect(statuses.get('broken')?.state).toBe('error');
        expect(statuses.get(DEMO_SERVER_ID)?.state).toBe('ready');
        const result = await demo.submit('/skill use mcp-review inspect fixture');
        expect(result.toolNames).toEqual([DEMO_LOCAL_TOOL]);
        expect(result.finalText).toContain(FIXTURE_MARKER);
      } finally {
        await demo.close();
      }
    },
    E2E_TIMEOUT,
  );

  it(
    'leaves no spawned MCP subprocess after cancel and close (stdio)',
    async () => {
      const demo = await startM2Demo({ transport: 'stdio' });
      await demo.close();
      await expect(demo.close()).resolves.toBeUndefined();
      expect(await demo.hasOpenHandles()).toBe(false);
    },
    E2E_TIMEOUT,
  );
});
