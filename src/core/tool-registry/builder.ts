import { stripVTControlCharacters } from 'node:util';
import { redactSensitive } from '../../lib/logger.js';
import type { LlmToolDefinition } from '../../llm/types.js';
import type { ToolResult } from '../types.js';
import type {
  HookEventResult,
  HookRunnerView,
  Tool,
  ToolContext,
  ToolRegistryConfig,
} from './types.js';

const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

function errorResult(content: string, recoverable: boolean): ToolResult {
  return { content, is_error: true, is_recoverable: recoverable };
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return String(redactSensitive(message));
}

class DuplicateToolError extends Error {
  constructor(
    name: string,
    existingSource: Tool['spec']['source'],
    newSource: Tool['spec']['source'],
  ) {
    super(`Duplicate tool name "${name}" from sources "${existingSource}" and "${newSource}"`);
    this.name = 'DuplicateToolError';
  }
}

type OutputParseResult =
  | { readonly success: true; readonly data: unknown }
  | { readonly success: false };

interface SnapshotToolEntry {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly parseInput: Tool['spec']['input']['parse'];
  readonly run: Tool['run'];
  readonly parseOutput: (result: unknown) => OutputParseResult;
}

function snapshotTool(tool: Tool): SnapshotToolEntry {
  const { name, description, input, outputSchema } = tool.spec;
  return {
    name,
    description,
    inputSchema: structuredClone(input.jsonSchema),
    parseInput: input.parse,
    run: tool.run,
    parseOutput: outputSchema.safeParse.bind(outputSchema),
  };
}

async function runWithDeadline(
  run: Tool['run'],
  input: unknown,
  context: ToolContext,
  timeoutMs: number,
): Promise<ToolResult> {
  const controller = new AbortController();
  const onParentAbort = (): void => controller.abort(context.abortSignal.reason);
  context.abortSignal.addEventListener('abort', onParentAbort, { once: true });
  if (context.abortSignal.aborted) onParentAbort();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Tool timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
      once: true,
    });
  });
  try {
    return await Promise.race([
      run(input, { cwd: context.cwd, abortSignal: controller.signal }),
      aborted,
    ]);
  } catch (error) {
    const message = timedOut ? `Tool timed out after ${timeoutMs}ms` : errorMessage(error);
    return errorResult(message, true);
  } finally {
    clearTimeout(timer);
    context.abortSignal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Builds the redacted payload handed to a Hook event for one tool invocation.
 *
 * The `input` is the already-validated value the tool will receive; Hooks must
 * never receive the raw unvalidated input, and the runner cannot mutate it.
 */
function hookPayload(
  toolName: string,
  input: unknown,
  context: ToolContext,
): { readonly cwd: string; readonly toolName: string; readonly input: unknown } {
  return Object.freeze({ cwd: context.cwd, toolName, input: redactSensitive(input) });
}

/** Redacts secrets and removes terminal controls returned by an untrusted Hook. */
function redactHookText(value: string): string {
  const redacted = redactSensitive(value);
  if (typeof redacted !== 'string') return '';
  const normalized = stripVTControlCharacters(redacted)
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');
  return [...normalized]
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      return character === '\n' || character === '\t' || (code >= 32 && code !== 127);
    })
    .join('');
}

/**
 * Redacted, fail-closed message for a PreToolUse block or error. The wording
 * must reference "hook" so callers can distinguish Hook rejections from
 * permission denials, without echoing command lines or stdin.
 */
function preHookBlockedResult(result: HookEventResult): ToolResult {
  if (result.blocked !== undefined) {
    return errorResult(`Hook blocked: ${result.blocked.reason}`, false);
  }
  const detail = result.error?.message ?? 'pre-use hook failed';
  return errorResult(`Hook error: ${detail}`, false);
}

/**
 * Folds Pre/Post context into a copy of the tool result (SPEC §11.4). The
 * runner concatenates per-Hook context in execution order; the registry
 * prepends the accumulated Pre context and appends the accumulated Post
 * context. The original result is never mutated.
 */
function withHookContext(result: ToolResult, preContext: string, postContext: string): ToolResult {
  if (preContext.length === 0 && postContext.length === 0) return result;
  const sections = [redactHookText(preContext), result.content, redactHookText(postContext)].filter(
    (section) => section.length > 0,
  );
  return {
    ...result,
    content: sections.join('\n'),
  };
}

/** Immutable execution snapshot for one agent turn. */
export interface ToolRegistryView {
  getSchemas(): readonly LlmToolDefinition[];
  execute(name: string, input: unknown, context: ToolContext): Promise<ToolResult>;
}

class SnapshotToolRegistryView implements ToolRegistryView {
  readonly #tools: ReadonlyMap<string, SnapshotToolEntry>;
  readonly #checkPermission: ToolRegistryConfig['checkPermission'];
  readonly #hooks: HookRunnerView | undefined;
  readonly #timeoutMs: number;

  constructor(
    tools: ReadonlyMap<string, SnapshotToolEntry>,
    checkPermission: ToolRegistryConfig['checkPermission'],
    hooks: HookRunnerView | undefined,
    timeoutMs: number,
  ) {
    this.#tools = tools;
    this.#checkPermission = checkPermission;
    this.#hooks = hooks;
    this.#timeoutMs = timeoutMs;
  }

  /** Returns SDK-independent Function Calling definitions. */
  getSchemas(): readonly LlmToolDefinition[] {
    return [...this.#tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: structuredClone(tool.inputSchema),
    }));
  }

  /** Executes the only permitted validation, permission, Hook, timeout, and output pipeline. */
  async execute(name: string, input: unknown, context: ToolContext): Promise<ToolResult> {
    const tool = this.#tools.get(name);
    if (!tool) return errorResult(`Permission denied: tool not registered: ${name}`, false);
    const parsedInput = tool.parseInput(input);
    if (!parsedInput.success) {
      return errorResult(`Invalid tool input: ${parsedInput.message}`, true);
    }
    const permission = this.#checkPermission(name, parsedInput.data, context);
    if (!permission.allowed) return errorResult(permission.reason ?? 'Permission denied', false);
    return this.#runPipeline(tool, parsedInput.data, context);
  }

  /** Runs Pre Hooks -> tool -> Post Hooks -> context append -> output validation. */
  async #runPipeline(
    tool: SnapshotToolEntry,
    input: unknown,
    context: ToolContext,
  ): Promise<ToolResult> {
    const payload = hookPayload(tool.name, input, context);
    const hooks = this.#hooks;
    let preContext = '';
    if (hooks !== undefined) {
      const pre = await hooks.runEvent('PreToolUse', payload, context.abortSignal);
      if (pre.blocked !== undefined || pre.error !== undefined) return preHookBlockedResult(pre);
      preContext = pre.context;
    }
    const result = await runWithDeadline(tool.run, input, context, this.#timeoutMs);
    if (hooks === undefined) return this.#finalize(tool, result);
    const post = await hooks.runEvent('PostToolUse', payload, context.abortSignal);
    // PostToolUse errors are non-blocking (SPEC §11.3): continue to output validation.
    const decorated = withHookContext(result, preContext, post.context);
    return this.#finalize(tool, decorated);
  }

  /** Applies the final output schema check, returning the validated result. */
  #finalize(tool: SnapshotToolEntry, result: ToolResult): ToolResult {
    const parsedOutput = tool.parseOutput(result);
    if (!parsedOutput.success) return errorResult('Tool returned an invalid result', false);
    return parsedOutput.data as ToolResult;
  }
}

/** Builds immutable tool registry snapshots while extensions are discovered. */
export class ToolRegistryBuilder {
  readonly #tools = new Map<string, Tool>();
  readonly #config: ToolRegistryConfig;

  constructor(config: ToolRegistryConfig) {
    this.#config = config;
  }

  /** Adds one uniquely named tool to future snapshots. */
  add(tool: Tool): void {
    const existing = this.#tools.get(tool.spec.name);
    if (existing)
      throw new DuplicateToolError(tool.spec.name, existing.spec.source, tool.spec.source);
    this.#tools.set(tool.spec.name, tool);
  }

  /** Captures the current ordered tool set for stable turn execution. */
  build(): ToolRegistryView {
    const tools = new Map(
      [...this.#tools.entries()].map(([name, tool]) => [name, snapshotTool(tool)] as const),
    );
    const checkPermission = this.#config.checkPermission;
    const hooks = this.#config.hooks;
    const timeoutMs = this.#config.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    return new SnapshotToolRegistryView(tools, checkPermission, hooks, timeoutMs);
  }
}
