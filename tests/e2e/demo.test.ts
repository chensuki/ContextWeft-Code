import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createM1Runtime, resolveLogLevel } from '../../src/bootstrap.js';
import { runAgentTurn } from '../../src/core/agent-loop/loop.js';
import type { LlmClient, LlmStreamEvent } from '../../src/llm/types.js';

const temporaryDirectories: string[] = [];

function toolEvents(id: string, name: string, input: unknown): readonly LlmStreamEvent[] {
  return [
    {
      type: 'tool_input_delta',
      index: 0,
      toolUseId: id,
      name,
      partialJson: JSON.stringify(input),
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_stop', stopReason: 'tool_use' },
  ];
}

function scriptedClient(scripts: readonly (readonly LlmStreamEvent[])[]): LlmClient {
  let index = 0;
  return {
    async *stream() {
      yield* scripts[index] ?? [];
      index += 1;
    },
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe('M1 demo', () => {
  it('validates log levels before startup', () => {
    expect(resolveLogLevel(undefined)).toBe('info');
    expect(resolveLogLevel('DEBUG')).toBe('debug');
    expect(() => resolveLogLevel('verbose')).toThrow(/LOG_LEVEL/);
  });

  it('assembles one provider and all six permitted tools', () => {
    const runtime = createM1Runtime({
      LLM_PROVIDER: 'deepseek',
      LLM_MODEL: 'explicit-model',
      LLM_API_KEY: 'test-key',
    });

    expect(runtime.config).toMatchObject({ provider: 'deepseek', model: 'explicit-model' });
    expect(runtime.toolRegistry.getSchemas()).toHaveLength(6);
  });

  it('runs model to WriteFile to ReadFile to final answer end-to-end', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'contextweft-e2e-'));
    temporaryDirectories.push(cwd);
    const runtime = createM1Runtime({
      LLM_PROVIDER: 'anthropic',
      LLM_MODEL: 'explicit-model',
      LLM_API_KEY: 'test-key',
    });
    const llmClient = scriptedClient([
      toolEvents('write', 'WriteFile', { file_path: 'demo.txt', content: 'hello M1' }),
      toolEvents('read', 'ReadFile', { file_path: 'demo.txt' }),
      [
        { type: 'text_delta', text: 'Created and verified demo.txt' },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_stop', stopReason: 'end_turn' },
      ],
    ]);

    const result = await runAgentTurn({
      llmClient,
      toolRegistry: runtime.toolRegistry,
      systemPrompt: runtime.systemPrompt,
      messages: [],
      userMessage: 'Create demo.txt and read it back',
      cwd,
      abortSignal: new AbortController().signal,
    });

    expect(result.status).toBe('completed');
    expect(result.steps).toBe(3);
    expect(await readFile(join(cwd, 'demo.txt'), 'utf8')).toBe('hello M1');
    expect(JSON.stringify(result.messages)).toContain('Created and verified demo.txt');
  });
});
