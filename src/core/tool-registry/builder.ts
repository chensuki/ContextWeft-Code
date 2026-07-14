import { redactSensitive } from '../../lib/logger.js';
import type { LlmToolDefinition } from '../../llm/types.js';
import type { ToolResult } from '../types.js';
import type { Tool, ToolContext, ToolRegistryConfig } from './types.js';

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

async function runWithDeadline(
  tool: Tool,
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
      tool.run(input, { cwd: context.cwd, abortSignal: controller.signal }),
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

/** Immutable execution snapshot for one agent turn. */
export interface ToolRegistryView {
  getSchemas(): readonly LlmToolDefinition[];
  execute(name: string, input: unknown, context: ToolContext): Promise<ToolResult>;
}

class SnapshotToolRegistryView implements ToolRegistryView {
  readonly #tools: ReadonlyMap<string, Tool>;
  readonly #config: ToolRegistryConfig;

  constructor(tools: ReadonlyMap<string, Tool>, config: ToolRegistryConfig) {
    this.#tools = tools;
    this.#config = config;
  }

  /** Returns SDK-independent Function Calling definitions. */
  getSchemas(): readonly LlmToolDefinition[] {
    return [...this.#tools.values()].map(({ spec }) => ({
      name: spec.name,
      description: spec.description,
      inputSchema: structuredClone(spec.input.jsonSchema),
    }));
  }

  /** Executes the only permitted validation, permission, timeout, and output pipeline. */
  async execute(name: string, input: unknown, context: ToolContext): Promise<ToolResult> {
    const tool = this.#tools.get(name);
    if (!tool) return errorResult(`Permission denied: tool not registered: ${name}`, false);
    const parsedInput = tool.spec.input.parse(input);
    if (!parsedInput.success) {
      return errorResult(`Invalid tool input: ${parsedInput.message}`, true);
    }
    const permission = this.#config.checkPermission(name, parsedInput.data, context);
    if (!permission.allowed) return errorResult(permission.reason ?? 'Permission denied', false);
    const result = await runWithDeadline(
      tool,
      parsedInput.data,
      context,
      this.#config.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
    );
    const parsedOutput = tool.spec.outputSchema.safeParse(result);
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
    return new SnapshotToolRegistryView(new Map(this.#tools), this.#config);
  }
}
