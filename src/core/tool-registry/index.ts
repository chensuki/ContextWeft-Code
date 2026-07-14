import { redactSensitive } from '../../lib/logger.js';
import { toLlmJsonSchema } from '../../llm/schema.js';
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

function validationMessage(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): string {
  return issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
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

export class ToolRegistry {
  readonly #tools = new Map<string, Tool>();
  readonly #config: ToolRegistryConfig;

  constructor(config: ToolRegistryConfig) {
    this.#config = config;
  }

  /** Registers a unique tool. */
  register(tool: Tool): void {
    if (this.#tools.has(tool.spec.name))
      throw new Error(`Tool already registered: ${tool.spec.name}`);
    this.#tools.set(tool.spec.name, tool);
  }

  /** Returns SDK-independent Function Calling definitions. */
  getSchemas(): readonly LlmToolDefinition[] {
    return [...this.#tools.values()].map(({ spec }) => ({
      name: spec.name,
      description: spec.description,
      inputSchema: toLlmJsonSchema(spec.inputSchema),
    }));
  }

  /** Returns the registered tool specs for diagnostics and validation. */
  getSpecs(): readonly Tool['spec'][] {
    return [...this.#tools.values()].map((tool) => tool.spec);
  }

  /** Executes the only permitted validation, permission, timeout, and output pipeline. */
  async execute(name: string, input: unknown, context: ToolContext): Promise<ToolResult> {
    const tool = this.#tools.get(name);
    if (!tool) return errorResult(`Permission denied: tool not registered: ${name}`, false);
    const parsedInput = tool.spec.inputSchema.safeParse(input);
    if (!parsedInput.success) {
      return errorResult(
        `Invalid tool input: ${validationMessage(parsedInput.error.issues)}`,
        true,
      );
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
