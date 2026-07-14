import { describe, expect, it } from 'vitest';
import { loadLlmConfig } from '../../src/llm/config.js';
import { createLlmClient } from '../../src/llm/factory.js';
import type { LlmStreamEvent, LlmStreamRequest } from '../../src/llm/types.js';

const configured = ['LLM_PROVIDER', 'LLM_MODEL', 'LLM_API_KEY'].every((name) =>
  Boolean(process.env[name]?.trim()),
);

async function run(request: LlmStreamRequest): Promise<readonly LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const event of createLlmClient(loadLlmConfig()).stream(request)) events.push(event);
  return events;
}

describe.skipIf(!configured)('selected provider integration', () => {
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
  });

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
  });
});
