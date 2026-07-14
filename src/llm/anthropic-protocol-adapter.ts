import type { JsonValue } from '../core/types.js';
import { mapSdkError, ProtocolError } from './errors.js';
import { toAnthropicMessages } from './format.js';
import type {
  LlmClient,
  LlmProvider,
  LlmStreamEvent,
  LlmStreamRequest,
  TokenUsage,
} from './types.js';

type RawRecord = Readonly<Record<string, unknown>>;

interface ToolBlockState {
  readonly id: string;
  readonly name: string;
}

interface StreamState {
  readonly tools: Map<number, ToolBlockState>;
  readonly opaque: Map<number, JsonValue>;
  stopReason: string;
}

export interface AnthropicProtocolAdapterOptions {
  readonly provider: LlmProvider;
  readonly model: string;
  readonly createStream: (
    params: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => AsyncIterable<unknown>;
}

function record(value: unknown, label: string): RawRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProtocolError(`${label} must be an object`);
  }
  return value as RawRecord;
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new ProtocolError(`${label} must be a string`);
  return value;
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function jsonValue(value: unknown): JsonValue {
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
    return value as JsonValue;
  }
  if (Array.isArray(value)) return value.map((entry) => jsonValue(entry));
  const source = record(value, 'Opaque block');
  return Object.fromEntries(Object.entries(source).map(([key, entry]) => [key, jsonValue(entry)]));
}

function usageFrom(value: unknown): TokenUsage {
  const usage = record(value, 'Usage');
  const cacheRead = usage.cache_read_input_tokens;
  const cacheWrite = usage.cache_creation_input_tokens;
  return {
    input: numberValue(usage.input_tokens),
    output: numberValue(usage.output_tokens),
    ...(typeof cacheRead === 'number' ? { cacheRead } : {}),
    ...(typeof cacheWrite === 'number' ? { cacheWrite } : {}),
  };
}

function startBlock(raw: RawRecord, state: StreamState): readonly LlmStreamEvent[] {
  const index = numberValue(raw.index);
  const block = record(raw.content_block, 'Content block');
  const type = stringValue(block.type, 'Content block type');
  if (type === 'text') return [];
  if (type === 'tool_use') {
    state.tools.set(index, {
      id: stringValue(block.id, 'Tool use id'),
      name: stringValue(block.name, 'Tool use name'),
    });
    return [];
  }
  if (type === 'thinking' || type === 'redacted_thinking') {
    state.opaque.set(index, jsonValue(block));
    return [];
  }
  throw new ProtocolError(`Unknown content block type: ${type}`);
}

function updateOpaque(index: number, delta: RawRecord, state: StreamState): void {
  const current = record(state.opaque.get(index), 'Opaque block state');
  if (delta.type === 'thinking_delta') {
    const previous = typeof current.thinking === 'string' ? current.thinking : '';
    state.opaque.set(
      index,
      jsonValue({ ...current, thinking: previous + stringValue(delta.thinking, 'Thinking delta') }),
    );
    return;
  }
  if (delta.type === 'signature_delta') {
    const previous = typeof current.signature === 'string' ? current.signature : '';
    state.opaque.set(
      index,
      jsonValue({
        ...current,
        signature: previous + stringValue(delta.signature, 'Signature delta'),
      }),
    );
    return;
  }
  throw new ProtocolError(`Unknown opaque delta type: ${String(delta.type)}`);
}

function deltaBlock(raw: RawRecord, state: StreamState): readonly LlmStreamEvent[] {
  const index = numberValue(raw.index);
  const delta = record(raw.delta, 'Content block delta');
  if (delta.type === 'text_delta') {
    return [{ type: 'text_delta', text: stringValue(delta.text, 'Text delta') }];
  }
  if (delta.type === 'input_json_delta') {
    const tool = state.tools.get(index);
    if (!tool) throw new ProtocolError(`Tool delta has no start block at index ${index}`);
    return [
      {
        type: 'tool_input_delta',
        index,
        toolUseId: tool.id,
        name: tool.name,
        partialJson: stringValue(delta.partial_json, 'Tool input delta'),
      },
    ];
  }
  updateOpaque(index, delta, state);
  return [];
}

function stopBlock(raw: RawRecord, state: StreamState): readonly LlmStreamEvent[] {
  const index = numberValue(raw.index);
  const opaque = state.opaque.get(index);
  state.tools.delete(index);
  state.opaque.delete(index);
  return [
    ...(opaque === undefined
      ? []
      : [{ type: 'opaque_block', index, block: { type: 'opaque_llm', value: opaque } } as const]),
    { type: 'content_block_stop', index },
  ];
}

function normalizeEvent(rawValue: unknown, state: StreamState): readonly LlmStreamEvent[] {
  const raw = record(rawValue, 'Stream event');
  const type = stringValue(raw.type, 'Stream event type');
  if (type === 'message_start') {
    const message = record(raw.message, 'Message start');
    return [{ type: 'usage', usage: usageFrom(message.usage) }];
  }
  if (type === 'content_block_start') return startBlock(raw, state);
  if (type === 'content_block_delta') return deltaBlock(raw, state);
  if (type === 'content_block_stop') return stopBlock(raw, state);
  if (type === 'message_delta') {
    const delta = record(raw.delta, 'Message delta');
    if (typeof delta.stop_reason === 'string') state.stopReason = delta.stop_reason;
    return [{ type: 'usage', usage: usageFrom(raw.usage) }];
  }
  if (type === 'message_stop') {
    return [{ type: 'message_stop', stopReason: state.stopReason }];
  }
  throw new ProtocolError(`Unknown stream event type: ${type}`);
}

function buildParams(model: string, request: LlmStreamRequest): Readonly<Record<string, unknown>> {
  return {
    model,
    system: request.systemPrompt,
    messages: toAnthropicMessages(request.messages),
    tools: request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    })),
    max_tokens: request.maxOutputTokens,
    stream: true,
  };
}

export class AnthropicProtocolAdapter implements LlmClient {
  readonly #options: AnthropicProtocolAdapterOptions;

  constructor(options: AnthropicProtocolAdapterOptions) {
    this.#options = options;
  }

  /** Streams one SDK request and normalizes its protocol events. */
  async *stream(request: LlmStreamRequest): AsyncIterable<LlmStreamEvent> {
    const state: StreamState = { tools: new Map(), opaque: new Map(), stopReason: 'unknown' };
    try {
      const rawStream = this.#options.createStream(
        buildParams(this.#options.model, request),
        request.abortSignal,
      );
      for await (const raw of rawStream) {
        for (const event of normalizeEvent(raw, state)) yield event;
      }
    } catch (error) {
      if (request.abortSignal.aborted) throw request.abortSignal.reason ?? error;
      yield { type: 'error', error: mapSdkError(error, this.#options.provider) };
    }
  }
}
