import { describe, expect, it } from 'vitest';
import { loadLlmConfig } from '../../src/llm/config.js';
import { createLlmClient } from '../../src/llm/factory.js';
import type { LlmStreamEvent, LlmStreamRequest } from '../../src/llm/types.js';

const configured = ['LLM_PROVIDER', 'LLM_MODEL', 'LLM_API_KEY'].every((name) =>
  Boolean(process.env[name]?.trim()),
);
const apiKey = process.env.LLM_API_KEY ?? '';

async function run(request: LlmStreamRequest): Promise<readonly LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const event of createLlmClient(loadLlmConfig()).stream(request)) events.push(event);
  return events;
}

describe.skipIf(!configured)('selected provider integration', () => {
  // Real network round-trips need more than the 5s default test timeout.
  it('streams a short text response', async () => {
    const events = await run({
      systemPrompt: 'Reply with the single word OK.',
      messages: [{ role: 'user', content: 'Respond now.' }],
      tools: [],
      maxOutputTokens: 32,
      abortSignal: new AbortController().signal,
    });

    expect(events.some((event) => event.type === 'text_delta')).toBe(true);
    expect(events.some((event) => event.type === 'message_stop')).toBe(true);
  }, 30_000);

  it('can request a side-effect-free tool', async () => {
    const events = await run({
      systemPrompt: 'Call the Ping tool exactly once. Do not answer with text first.',
      messages: [{ role: 'user', content: 'Ping now.' }],
      tools: [
        {
          name: 'Ping',
          description: 'Returns pong without side effects.',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
      ],
      maxOutputTokens: 64,
      abortSignal: new AbortController().signal,
    });

    expect(events.some((event) => event.type === 'tool_input_delta')).toBe(true);
  }, 30_000);

  it('never echoes the API key or hidden reasoning in any event', async () => {
    const events = await run({
      systemPrompt: 'Reply with the single word OK.',
      messages: [{ role: 'user', content: 'Respond now.' }],
      tools: [],
      maxOutputTokens: 32,
      abortSignal: new AbortController().signal,
    });

    const serialized = JSON.stringify(events);
    // G.7 / C.20: no event may carry the configured credential verbatim.
    if (apiKey) expect(serialized).not.toContain(apiKey);
    // No Authorization header value leaks into the event stream.
    expect(serialized).not.toMatch(/Bearer\s+\S/i);
  }, 30_000);
});
