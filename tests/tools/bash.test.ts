import { describe, expect, it } from 'vitest';
import type { ToolContext } from '../../src/core/tool-registry/types.js';
import { bashTool } from '../../src/tools/bash.js';

function context(signal = new AbortController().signal): ToolContext {
  return { cwd: process.cwd(), abortSignal: signal };
}

function nodeCommand(script: string): string {
  return `"${process.execPath}" -e ${JSON.stringify(script)}`;
}

describe('Bash', () => {
  it('returns stdout and structured exit metadata', async () => {
    const result = await bashTool.run(
      { command: nodeCommand("process.stdout.write('ok')") },
      context(),
    );

    expect(result).toMatchObject({
      content: 'ok',
      is_error: false,
      metadata: { exitCode: 0, timedOut: false, cancelled: false },
    });
  });

  it('keeps non-zero exit status separate from timeout and cancellation', async () => {
    const result = await bashTool.run({ command: nodeCommand('process.exit(7)') }, context());

    expect(result).toMatchObject({
      is_error: true,
      is_recoverable: true,
      metadata: { exitCode: 7, timedOut: false, cancelled: false },
    });
  });

  it('removes credential-like environment variables from the child', async () => {
    const previous = process.env.LLM_API_KEY;
    process.env.LLM_API_KEY = 'must-not-leak';
    try {
      const result = await bashTool.run(
        { command: nodeCommand("process.stdout.write(process.env.LLM_API_KEY ?? 'missing')") },
        context(),
      );
      expect(result.content).toBe('missing');
    } finally {
      if (previous === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = previous;
    }
  });

  it('bounds large output while keeping the head and tail', async () => {
    const result = await bashTool.run(
      { command: nodeCommand("process.stdout.write('HEAD' + 'x'.repeat(1100000) + 'TAIL')") },
      context(),
    );

    expect(result.content.length).toBeLessThan(1_050_000);
    expect(result.content).toContain('HEAD');
    expect(result.content).toContain('TAIL');
    expect(result.content).toContain('truncated');
  });

  it('terminates a timed-out command with explicit metadata', async () => {
    const result = await bashTool.run(
      { command: nodeCommand('setTimeout(() => {}, 2000)'), timeout: 30 },
      context(),
    );

    expect(result).toMatchObject({
      is_error: true,
      is_recoverable: true,
      metadata: { timedOut: true, cancelled: false },
    });
  });
});
