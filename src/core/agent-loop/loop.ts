import { redactSensitive } from '../../lib/logger.js';
import { DEFAULT_MAX_OUTPUT_TOKENS } from '../../llm/constants.js';
import { LLMError, ProtocolError } from '../../llm/errors.js';
import type { LlmStreamEvent, TokenUsage } from '../../llm/types.js';
import { buildRuntimeContext } from '../prompt/index.js';
import type { ContentBlock, Message } from '../types.js';
import type {
  AgentStepSnapshot,
  AgentTurnConfig,
  AgentTurnResult,
  SnapshotContentBlock,
  SnapshotMessage,
} from './types.js';

interface ToolFragment {
  readonly id: string;
  readonly name: string;
  readonly json: string;
}

interface CollectedStep {
  readonly assistant: Message;
  readonly toolCalls: readonly Extract<ContentBlock, { readonly type: 'tool_use' }>[];
  readonly usage: TokenUsage;
}

function addUsage(left: TokenUsage, right: TokenUsage): TokenUsage {
  return {
    input: left.input + right.input,
    output: left.output + right.output,
    ...(left.cacheRead !== undefined || right.cacheRead !== undefined
      ? { cacheRead: (left.cacheRead ?? 0) + (right.cacheRead ?? 0) }
      : {}),
    ...(left.cacheWrite !== undefined || right.cacheWrite !== undefined
      ? { cacheWrite: (left.cacheWrite ?? 0) + (right.cacheWrite ?? 0) }
      : {}),
  };
}

function parseTool(fragment: ToolFragment): Extract<ContentBlock, { readonly type: 'tool_use' }> {
  try {
    return {
      type: 'tool_use',
      id: fragment.id,
      name: fragment.name,
      input: JSON.parse(fragment.json),
    };
  } catch (error) {
    throw new ProtocolError(`Invalid JSON for tool ${fragment.name}`, {
      recoverable: true,
      cause: error,
    });
  }
}

function handleDelta(
  event: LlmStreamEvent,
  fragments: Map<number, ToolFragment>,
  blocks: Map<number, ContentBlock>,
  text: { value: string },
): void {
  if (event.type === 'text_delta') text.value += event.text;
  if (event.type === 'opaque_block') blocks.set(event.index, event.block);
  if (event.type === 'tool_input_delta') {
    const current = fragments.get(event.index);
    fragments.set(event.index, {
      id: event.toolUseId,
      name: event.name,
      json: `${current?.json ?? ''}${event.partialJson}`,
    });
  }
  if (event.type !== 'content_block_stop') return;
  const tool = fragments.get(event.index);
  if (tool) blocks.set(event.index, parseTool(tool));
  else if (!blocks.has(event.index)) blocks.set(event.index, { type: 'text', text: text.value });
  text.value = '';
}

async function collectStep(
  config: AgentTurnConfig,
  messages: readonly Message[],
): Promise<CollectedStep> {
  const blocks = new Map<number, ContentBlock>();
  const fragments = new Map<number, ToolFragment>();
  const text = { value: '' };
  let usage: TokenUsage = { input: 0, output: 0 };
  const stream = config.llmClient.stream({
    systemPrompt: config.systemPrompt,
    messages,
    tools: config.toolRegistry.getSchemas(),
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    abortSignal: config.abortSignal,
  });
  for await (const event of stream) {
    if (event.type !== 'opaque_block') config.onEvent?.(event);
    if (event.type === 'error') throw event.error;
    if (event.type === 'usage') usage = addUsage(usage, event.usage);
    handleDelta(event, fragments, blocks, text);
    if (event.type === 'content_block_stop') {
      const block = blocks.get(event.index);
      if (block?.type === 'tool_use') {
        config.onEvent?.({
          type: 'tool_call',
          toolUseId: block.id,
          name: block.name,
          input: redactSensitive(block.input),
        });
      }
    }
  }
  const content = [...blocks.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, block]) => block);
  if (content.length === 0) {
    throw new ProtocolError('LLM returned an empty assistant message', { recoverable: true });
  }
  const toolCalls = content.filter(
    (block): block is Extract<ContentBlock, { readonly type: 'tool_use' }> =>
      block.type === 'tool_use',
  );
  return { assistant: { role: 'assistant', content }, toolCalls, usage };
}

function normalizeSignature(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => normalizeSignature(entry));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, normalizeSignature(entry)]),
  );
}

function toolSignature(call: Extract<ContentBlock, { readonly type: 'tool_use' }>): string {
  return JSON.stringify({ name: call.name, input: normalizeSignature(call.input) });
}

function hasLoop(signatures: readonly string[], window: number): boolean {
  if (signatures.length < window) return false;
  const recent = signatures.slice(-window);
  return recent.every((signature) => signature === recent[0]);
}

function opaqueOriginalType(
  value: Extract<ContentBlock, { readonly type: 'opaque_llm' }>['value'],
): 'thinking' | 'redacted_thinking' {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'thinking';
  const object = value as { readonly [key: string]: unknown };
  return object.type === 'redacted_thinking' ? 'redacted_thinking' : 'thinking';
}

function snapshotBlock(block: ContentBlock): SnapshotContentBlock {
  if (block.type === 'opaque_llm') {
    return { type: 'opaque_llm', redacted: true, originalType: opaqueOriginalType(block.value) };
  }
  if (block.type === 'text') return { ...block, text: String(redactSensitive(block.text)) };
  if (block.type === 'tool_use') return { ...block, input: redactSensitive(block.input) };
  return { ...block, content: String(redactSensitive(block.content)) };
}

function snapshotMessage(message: Message): SnapshotMessage {
  return {
    role: message.role,
    content:
      typeof message.content === 'string'
        ? String(redactSensitive(message.content))
        : message.content.map((block) => snapshotBlock(block)),
    ...(message.visibility === undefined ? {} : { visibility: message.visibility }),
  };
}

function createSnapshot(
  step: number,
  messages: readonly Message[],
  signatures: readonly string[],
): AgentStepSnapshot {
  return {
    step,
    messages: messages.map((message) => snapshotMessage(message)),
    recentToolSignatures: [...signatures],
  };
}

async function executeTools(
  config: AgentTurnConfig,
  calls: CollectedStep['toolCalls'],
): Promise<Message> {
  const results = await Promise.all(
    calls.map(async (call) => {
      const result = await config.toolRegistry.execute(call.name, call.input, {
        cwd: config.cwd,
        abortSignal: config.abortSignal,
      });
      config.onEvent?.({
        type: 'tool_result',
        toolUseId: call.id,
        result: {
          content: String(redactSensitive(result.content)),
          is_error: result.is_error,
          is_recoverable: result.is_recoverable,
        },
      });
      return result;
    }),
  );
  return {
    role: 'user',
    content: results.map((result, index) => ({
      type: 'tool_result',
      tool_use_id: calls[index]?.id ?? '',
      content: result.content,
      is_error: result.is_error,
      is_recoverable: result.is_recoverable,
    })),
  };
}

function failureResult(
  status: AgentTurnResult['status'],
  history: readonly Message[],
  steps: number,
  usage: TokenUsage,
  started: number,
  error?: LLMError,
): AgentTurnResult {
  return {
    status,
    messages: history,
    steps,
    usage,
    durationMs: Date.now() - started,
    ...(error === undefined ? {} : { error }),
  };
}

function initialHistory(config: AgentTurnConfig): readonly Message[] {
  return [
    ...config.messages,
    buildRuntimeContext({ cwd: config.cwd, platform: process.platform }),
    ...(config.extensionContext ?? []),
    { role: 'user', content: config.userMessage },
  ];
}

function asLlmError(error: unknown): LLMError {
  if (error instanceof LLMError) return error;
  return new LLMError(error instanceof Error ? error.message : String(error), { cause: error });
}

/** Runs one user turn from initial request through all model-directed tool steps. */
export async function runAgentTurn(config: AgentTurnConfig): Promise<AgentTurnResult> {
  const started = Date.now();
  const maxSteps = config.maxSteps ?? 50;
  const loopWindow = config.loopWindow ?? 5;
  let history = initialHistory(config);
  let usage: TokenUsage = { input: 0, output: 0 };
  let signatures: readonly string[] = [];
  try {
    if (!Number.isInteger(maxSteps) || maxSteps <= 0) {
      throw new ProtocolError('maxSteps must be a positive integer');
    }
    for (let step = 1; step <= maxSteps; step += 1) {
      if (config.abortSignal.aborted) throw config.abortSignal.reason;
      const collected = await collectStep(config, history);
      usage = addUsage(usage, collected.usage);
      history = [...history, collected.assistant];
      const nextSignatures = [
        ...signatures,
        ...collected.toolCalls.map((call) => toolSignature(call)),
      ];
      if (hasLoop(nextSignatures, loopWindow)) {
        return failureResult(
          'failed',
          history,
          step,
          usage,
          started,
          new LLMError('Repeated tool-call loop detected'),
        );
      }
      signatures = nextSignatures.slice(-loopWindow);
      if (collected.toolCalls.length === 0) {
        config.onStep?.(createSnapshot(step, history, signatures));
        return failureResult('completed', history, step, usage, started);
      }
      history = [...history, await executeTools(config, collected.toolCalls)];
      config.onStep?.(createSnapshot(step, history, signatures));
    }
    return failureResult(
      'failed',
      history,
      maxSteps,
      usage,
      started,
      new LLMError('Maximum agent steps exceeded'),
    );
  } catch (error) {
    if (config.abortSignal.aborted) return failureResult('cancelled', history, 0, usage, started);
    return failureResult('failed', history, 0, usage, started, asLlmError(error));
  }
}
