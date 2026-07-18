import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { runAgentTurn } from '../../../src/core/agent-loop/loop.js';
import type { AgentUiEvent } from '../../../src/core/agent-loop/types.js';
import {
  ToolRegistryBuilder,
  type ToolRegistryView,
} from '../../../src/core/tool-registry/index.js';
import type { Tool } from '../../../src/core/tool-registry/types.js';
import { createZodValidator } from '../../../src/core/tool-registry/validator.js';
import type { Message } from '../../../src/core/types.js';
import type { LlmClient, LlmStreamEvent } from '../../../src/llm/types.js';
import { TOOL_RESULT_SCHEMA } from '../../../src/tools/_utils.js';

function scriptedClient(scripts: readonly (readonly LlmStreamEvent[])[]): LlmClient {
  let call = 0;
  return {
    async *stream() {
      const events = scripts[call] ?? [];
      call += 1;
      yield* events;
    },
  };
}

function registry(tools: readonly Tool[] = []): ToolRegistryView {
  const builder = new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) });
  for (const tool of tools) builder.add(tool);
  return builder.build();
}

function tool(name: string, run: Tool['run']): Tool {
  return {
    spec: {
      name,
      description: `${name} fixture`,
      input: createZodValidator(z.object({ value: z.number() })),
      outputSchema: TOOL_RESULT_SCHEMA,
      source: 'builtin',
    },
    run,
  };
}

describe('runAgentTurn', () => {
  it('completes a text-only turn without mutating input history', async () => {
    const input: readonly Message[] = [{ role: 'user', content: 'earlier' }];
    const events: AgentUiEvent[] = [];
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: input,
      userMessage: 'hello',
      llmClient: scriptedClient([
        [
          { type: 'text_delta', text: 'Hi' },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_stop', stopReason: 'end_turn' },
        ],
      ]),
      toolRegistry: registry(),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
      onEvent: (event) => events.push(event),
    });

    expect(result.status).toBe('completed');
    expect(input).toEqual([{ role: 'user', content: 'earlier' }]);
    expect(result.messages.slice(-3)).toMatchObject([
      { role: 'user', visibility: 'internal' },
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] },
    ]);
    expect(events.some((event) => event.type === 'text_delta')).toBe(true);
  });

  it('executes tools concurrently and restores result order before the next model step', async () => {
    let active = 0;
    let maximumActive = 0;
    const events: AgentUiEvent[] = [];
    const makeRun =
      (label: string): Tool['run'] =>
      async () => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise((resolve) => setTimeout(resolve, label === 'A' ? 20 : 5));
        active -= 1;
        return { content: label, is_error: false, is_recoverable: false };
      };
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'run both',
      llmClient: scriptedClient([
        [
          {
            type: 'tool_input_delta',
            index: 0,
            toolUseId: 'a',
            name: 'A',
            partialJson: '{"value":1}',
          },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'tool_input_delta',
            index: 1,
            toolUseId: 'b',
            name: 'B',
            partialJson: '{"value":2}',
          },
          { type: 'content_block_stop', index: 1 },
          { type: 'message_stop', stopReason: 'tool_use' },
        ],
        [
          { type: 'text_delta', text: 'done' },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_stop', stopReason: 'end_turn' },
        ],
      ]),
      toolRegistry: registry([tool('A', makeRun('A')), tool('B', makeRun('B'))]),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
      onEvent: (event) => events.push(event),
    });

    expect(result.status).toBe('completed');
    expect(maximumActive).toBe(2);
    expect(events).toContainEqual({
      type: 'tool_call',
      toolUseId: 'a',
      name: 'A',
      input: { value: 1 },
    });
    expect(events).toContainEqual({
      type: 'tool_result',
      toolUseId: 'a',
      result: { content: 'A', is_error: false, is_recoverable: false },
    });
    expect(events.findIndex((event) => event.type === 'tool_result')).toBeLessThan(
      events.map((event) => event.type).lastIndexOf('text_delta'),
    );
    const resultMessage = result.messages.find(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some((block) => block.type === 'tool_result'),
    );
    expect(resultMessage?.content).toMatchObject([
      { type: 'tool_result', tool_use_id: 'a', content: 'A' },
      { type: 'tool_result', tool_use_id: 'b', content: 'B' },
    ]);
  });

  it('redacts opaque blocks from UI events and step snapshots while preserving live history', async () => {
    const visible: { readonly type: string }[] = [];
    const snapshots: unknown[] = [];
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'think',
      llmClient: scriptedClient([
        [
          {
            type: 'opaque_block',
            index: 0,
            block: {
              type: 'opaque_llm',
              value: { type: 'thinking', thinking: 'hidden', signature: 'sig' },
            },
          },
          { type: 'content_block_stop', index: 0 },
          { type: 'text_delta', text: 'visible' },
          { type: 'content_block_stop', index: 1 },
          { type: 'message_stop', stopReason: 'end_turn' },
        ],
      ]),
      toolRegistry: registry(),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
      onEvent: (event) => visible.push(event),
      onStep: (snapshot) => snapshots.push(snapshot),
    });

    expect(visible.some((event) => event.type === 'opaque_block')).toBe(false);
    expect(JSON.stringify(snapshots)).not.toContain('hidden');
    expect(JSON.stringify(snapshots)).toContain('"redacted":true');
    expect(JSON.stringify(result.messages)).toContain('hidden');
  });

  it('rejects fragmented invalid JSON without executing a tool', async () => {
    let calls = 0;
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'invalid',
      llmClient: scriptedClient([
        [
          { type: 'tool_input_delta', index: 0, toolUseId: 'a', name: 'A', partialJson: '{bad' },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_stop', stopReason: 'tool_use' },
        ],
      ]),
      toolRegistry: registry([
        tool('A', async () => {
          calls += 1;
          return { content: 'called', is_error: false, is_recoverable: false };
        }),
      ]),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
    });

    expect(result.status).toBe('failed');
    expect(result.error?.name).toBe('ProtocolError');
    expect(calls).toBe(0);
  });

  it('stops repeated tool signatures before executing the fifth duplicate', async () => {
    let calls = 0;
    const repeated = [
      {
        type: 'tool_input_delta',
        index: 0,
        toolUseId: 'same',
        name: 'A',
        partialJson: '{"value":1}',
      },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_stop', stopReason: 'tool_use' },
    ] satisfies readonly LlmStreamEvent[];
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'loop',
      llmClient: scriptedClient([repeated, repeated, repeated, repeated, repeated]),
      toolRegistry: registry([
        tool('A', async () => {
          calls += 1;
          return { content: String(calls), is_error: false, is_recoverable: false };
        }),
      ]),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
    });

    expect(result.status).toBe('failed');
    expect(result.error?.message).toMatch(/loop/i);
    expect(calls).toBe(4);
  });

  it('honors cancellation before making an LLM request', async () => {
    let calls = 0;
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    const llmClient: LlmClient = {
      async *stream() {
        calls += 1;
        yield { type: 'text_delta', text: 'unexpected' };
      },
    };

    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'cancel',
      llmClient,
      toolRegistry: registry(),
      cwd: process.cwd(),
      abortSignal: controller.signal,
    });

    expect(result.status).toBe('cancelled');
    expect(calls).toBe(0);
  });

  it('enforces a configurable maximum step count', async () => {
    const repeated = [
      { type: 'tool_input_delta', index: 0, toolUseId: 'a', name: 'A', partialJson: '{"value":1}' },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_stop', stopReason: 'tool_use' },
    ] satisfies readonly LlmStreamEvent[];
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'keep going',
      llmClient: scriptedClient([repeated, repeated]),
      toolRegistry: registry([
        tool('A', async () => ({ content: 'ok', is_error: false, is_recoverable: false })),
      ]),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
      maxSteps: 2,
      loopWindow: 5,
    });

    expect(result.status).toBe('failed');
    expect(result.steps).toBe(2);
    expect(result.error?.message).toMatch(/maximum/i);
  });

  it('fails an empty assistant response instead of completing a blank turn', async () => {
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'answer me',
      llmClient: scriptedClient([[{ type: 'message_stop', stopReason: 'end_turn' }]]),
      toolRegistry: registry(),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
    });

    expect(result.status).toBe('failed');
    expect(result.error?.name).toBe('ProtocolError');
    expect(result.error?.message).toMatch(/empty/i);
  });

  it.each([
    0, -1, 1.5,
  ])('rejects invalid maxSteps=%s before calling the model', async (maxSteps) => {
    let calls = 0;
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'answer me',
      llmClient: {
        async *stream() {
          calls += 1;
          yield { type: 'message_stop' as const, stopReason: 'end_turn' };
        },
      },
      toolRegistry: registry(),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
      maxSteps,
    });

    expect(result.status).toBe('failed');
    expect(result.error?.message).toMatch(/positive integer/i);
    expect(calls).toBe(0);
  });

  it('appends a second turn without mutating the first result history', async () => {
    const first = await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'first',
      llmClient: scriptedClient([
        [
          { type: 'text_delta', text: 'one' },
          { type: 'content_block_stop', index: 0 },
        ],
      ]),
      toolRegistry: registry(),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
    });
    const saved = JSON.stringify(first.messages);
    const second = await runAgentTurn({
      systemPrompt: 'system',
      messages: first.messages,
      userMessage: 'second',
      llmClient: scriptedClient([
        [
          { type: 'text_delta', text: 'two' },
          { type: 'content_block_stop', index: 0 },
        ],
      ]),
      toolRegistry: registry(),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
    });

    expect(JSON.stringify(first.messages)).toBe(saved);
    expect(JSON.stringify(second.messages)).toContain('first');
    expect(JSON.stringify(second.messages)).toContain('second');
  });
});
