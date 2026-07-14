import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { AnthropicProtocolAdapter } from '../../src/llm/anthropic-protocol-adapter.js';
import type { LlmProvider, LlmStreamEvent, LlmStreamRequest } from '../../src/llm/types.js';

const PROVIDERS = ['anthropic', 'glm', 'deepseek', 'minimax'] as const;

async function fixture(provider: LlmProvider): Promise<readonly unknown[]> {
  const url = new URL(`../fixtures/llm/${provider}/contract.json`, import.meta.url);
  return JSON.parse(await readFile(url, 'utf8')) as readonly unknown[];
}

async function normalized(provider: LlmProvider): Promise<readonly LlmStreamEvent[]> {
  const values = await fixture(provider);
  const adapter = new AnthropicProtocolAdapter({
    provider,
    model: 'fixture-model',
    createStream: async function* () {
      yield* values;
    },
  });
  const request: LlmStreamRequest = {
    systemPrompt: 'system',
    messages: [{ role: 'user', content: 'fixture' }],
    tools: [],
    maxOutputTokens: 32,
    abortSignal: new AbortController().signal,
  };
  const events: LlmStreamEvent[] = [];
  for await (const event of adapter.stream(request)) events.push(event);
  return events;
}

describe('provider contract fixtures', () => {
  it('maps all registered providers to identical internal semantics', async () => {
    const results = await Promise.all(PROVIDERS.map((provider) => normalized(provider)));

    for (const result of results.slice(1)) expect(result).toEqual(results[0]);
    expect(results[0]).toContainEqual({ type: 'text_delta', text: 'fixture response' });
    expect(results[0]).toContainEqual({
      type: 'tool_input_delta',
      index: 1,
      toolUseId: 'fixture-tool',
      name: 'ReadFile',
      partialJson: '{"file_path":"README.md"}',
    });
    expect(results[0]?.some((event) => event.type === 'opaque_block')).toBe(true);
  });
});
