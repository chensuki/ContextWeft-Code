import { describe, expect, it, vi } from 'vitest';
import { AnthropicProtocolAdapter } from '../../src/llm/anthropic-protocol-adapter.js';
import { StreamIdleTimeoutError } from '../../src/llm/errors.js';
import type { LlmStreamEvent, LlmStreamRequest } from '../../src/llm/types.js';

async function* events(values: readonly unknown[]): AsyncIterable<unknown> {
  yield* values;
}

async function collect(
  adapter: AnthropicProtocolAdapter,
  abortSignal: AbortSignal = new AbortController().signal,
): Promise<readonly LlmStreamEvent[]> {
  const request: LlmStreamRequest = {
    systemPrompt: 'system rules',
    messages: [{ role: 'user', content: 'hello' }],
    tools: [{ name: 'ReadFile', description: 'read', inputSchema: { type: 'object' } }],
    maxOutputTokens: 128,
    abortSignal,
  };
  const output: LlmStreamEvent[] = [];
  for await (const event of adapter.stream(request)) output.push(event);
  return output;
}

function delayed(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('AnthropicProtocolAdapter', () => {
  it('normalizes text, fragmented tool input, usage, stop, and opaque blocks', async () => {
    let captured: Readonly<Record<string, unknown>> | undefined;
    const raw = [
      {
        type: 'message_start',
        message: {
          usage: {
            input_tokens: 10,
            output_tokens: 0,
            cache_read_input_tokens: 2,
            cache_creation_input_tokens: 1,
          },
        },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'tool-1', name: 'ReadFile', input: {} },
      },
      {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: '{"file_' },
      },
      {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: 'path":"a.txt"}' },
      },
      { type: 'content_block_stop', index: 1 },
      {
        type: 'content_block_start',
        index: 2,
        content_block: { type: 'thinking', thinking: '', signature: '' },
      },
      {
        type: 'content_block_delta',
        index: 2,
        delta: { type: 'thinking_delta', thinking: 'hidden' },
      },
      {
        type: 'content_block_delta',
        index: 2,
        delta: { type: 'signature_delta', signature: 'sig' },
      },
      { type: 'content_block_stop', index: 2 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use' },
        usage: { input_tokens: null, output_tokens: 5 },
      },
      { type: 'message_stop' },
    ];
    const adapter = new AnthropicProtocolAdapter({
      provider: 'anthropic',
      model: 'model',
      createStream: (params) => {
        captured = params;
        return events(raw);
      },
    });

    expect(await collect(adapter)).toEqual([
      { type: 'usage', usage: { input: 10, output: 0, cacheRead: 2, cacheWrite: 1 } },
      { type: 'text_delta', text: 'Hi' },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'tool_input_delta',
        index: 1,
        toolUseId: 'tool-1',
        name: 'ReadFile',
        partialJson: '{"file_',
      },
      {
        type: 'tool_input_delta',
        index: 1,
        toolUseId: 'tool-1',
        name: 'ReadFile',
        partialJson: 'path":"a.txt"}',
      },
      { type: 'content_block_stop', index: 1 },
      {
        type: 'opaque_block',
        index: 2,
        block: {
          type: 'opaque_llm',
          value: { type: 'thinking', thinking: 'hidden', signature: 'sig' },
        },
      },
      { type: 'content_block_stop', index: 2 },
      { type: 'usage', usage: { input: 0, output: 5 } },
      { type: 'message_stop', stopReason: 'tool_use' },
    ]);
    expect(captured).toMatchObject({
      model: 'model',
      system: 'system rules',
      max_tokens: 128,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
      tools: [{ name: 'ReadFile', description: 'read', input_schema: { type: 'object' } }],
    });
  });

  it('returns a protocol error for unknown content blocks', async () => {
    const adapter = new AnthropicProtocolAdapter({
      provider: 'deepseek',
      model: 'model',
      createStream: () =>
        events([
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'future_block', value: 'unknown' },
          },
        ]),
    });

    const result = await collect(adapter);
    expect(result).toHaveLength(1);
    expect(result[0]?.type).toBe('error');
    if (result[0]?.type === 'error') expect(result[0].error.name).toBe('ProtocolError');
  });

  it('aborts the SDK request after one complete idle interval', async () => {
    vi.useFakeTimers();
    try {
      let sdkSignal: AbortSignal | undefined;
      const adapter = new AnthropicProtocolAdapter({
        provider: 'anthropic',
        model: 'model',
        streamIdleTimeoutMs: 100,
        createStream: async function* (_params, signal) {
          sdkSignal = signal;
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        },
      });

      const pending = collect(adapter);
      await vi.advanceTimersByTimeAsync(100);
      const result = await pending;

      expect(sdkSignal?.aborted).toBe(true);
      expect(result).toHaveLength(1);
      expect(result[0]?.type).toBe('error');
      if (result[0]?.type === 'error') {
        expect(result[0].error).toBeInstanceOf(StreamIdleTimeoutError);
        expect(result[0].error).toMatchObject({ recoverable: true, retryable: true });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('resets the idle timer for every raw event without imposing a total timeout', async () => {
    vi.useFakeTimers();
    try {
      let sdkSignal: AbortSignal | undefined;
      const adapter = new AnthropicProtocolAdapter({
        provider: 'minimax',
        model: 'model',
        streamIdleTimeoutMs: 100,
        createStream: async function* (_params, signal) {
          sdkSignal = signal;
          await delayed(60);
          yield { type: 'message_start', message: { usage: {} } };
          await delayed(60);
          yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {} };
          await delayed(60);
          yield { type: 'message_stop' };
        },
      });

      const pending = collect(adapter);
      await vi.advanceTimersByTimeAsync(180);
      const result = await pending;

      expect(sdkSignal?.aborted).toBe(false);
      expect(result.at(-1)).toEqual({ type: 'message_stop', stopReason: 'end_turn' });
      expect(result.some((event) => event.type === 'error')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not mark a timeout retryable after a raw event with no public projection', async () => {
    vi.useFakeTimers();
    try {
      const adapter = new AnthropicProtocolAdapter({
        provider: 'deepseek',
        model: 'model',
        streamIdleTimeoutMs: 100,
        createStream: async function* (_params, signal) {
          yield { type: 'content_block_start', index: 0, content_block: { type: 'text' } };
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        },
      });

      const pending = collect(adapter);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(100);
      const result = await pending;

      expect(result).toHaveLength(1);
      expect(result[0]?.type).toBe('error');
      if (result[0]?.type === 'error') expect(result[0].error.retryable).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves an external cancellation reason before the idle deadline', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      let sdkSignal: AbortSignal | undefined;
      const adapter = new AnthropicProtocolAdapter({
        provider: 'glm',
        model: 'model',
        streamIdleTimeoutMs: 100,
        createStream: async function* (_params, signal) {
          sdkSignal = signal;
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        },
      });
      const pending = collect(adapter, controller.signal);
      const assertion = expect(pending).rejects.toThrow('user cancelled');

      controller.abort(new Error('user cancelled'));
      await vi.advanceTimersByTimeAsync(100);

      await assertion;
      expect(sdkSignal?.reason).toBe(controller.signal.reason);
    } finally {
      vi.useRealTimers();
    }
  });
});
