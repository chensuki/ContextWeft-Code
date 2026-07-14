import { describe, expect, it } from 'vitest';
import { AnthropicProtocolAdapter } from '../../src/llm/anthropic-protocol-adapter.js';
import type { LlmStreamEvent, LlmStreamRequest } from '../../src/llm/types.js';

async function* events(values: readonly unknown[]): AsyncIterable<unknown> {
  yield* values;
}

async function collect(adapter: AnthropicProtocolAdapter): Promise<readonly LlmStreamEvent[]> {
  const request: LlmStreamRequest = {
    systemPrompt: 'system rules',
    messages: [{ role: 'user', content: 'hello' }],
    tools: [{ name: 'ReadFile', description: 'read', inputSchema: { type: 'object' } }],
    maxOutputTokens: 128,
    abortSignal: new AbortController().signal,
  };
  const output: LlmStreamEvent[] = [];
  for await (const event of adapter.stream(request)) output.push(event);
  return output;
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
});
