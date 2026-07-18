import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../src/core/tool-registry/types.js';
import { bashTool, sanitizedEnvironment } from '../../src/tools/bash.js';

vi.setConfig({ testTimeout: 30_000 });

function context(signal = new AbortController().signal): ToolContext {
  return { cwd: process.cwd(), abortSignal: signal };
}

function nodeCommand(script: string): string {
  const executable =
    process.platform === 'win32' ? process.execPath.replaceAll('\\', '/') : process.execPath;
  return `"${executable}" -e ${JSON.stringify(script)}`;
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

  it('removes generic and vendor credential names from copied environments', () => {
    expect(
      sanitizedEnvironment({
        LLM_API_KEY: 'one',
        ANTHROPIC_API_KEY: 'two',
        ANTHROPIC_AUTH_TOKEN: 'three',
        SERVICE_SECRET: 'four',
        USER_PASSWORD: 'five',
        SAFE_VALUE: 'visible',
      }),
    ).toEqual({ SAFE_VALUE: 'visible' });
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

  it('does not split UTF-8 characters at the bounded head boundary', async () => {
    const script = "process.stdout.write('a'.repeat(524287) + '中' + 'x'.repeat(600000) + '尾')";
    const result = await bashTool.run({ command: nodeCommand(script) }, context());

    expect(result.content).toContain('truncated');
    expect(result.content).not.toContain('\uFFFD');
    expect(result.content).toContain('尾');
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

  it('cancels the process tree before a child can write a delayed marker', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'contextweft-bash-cancel-'));
    const marker = join(directory, 'marker.txt');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('cancelled')), 30);
    try {
      const script = `setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(marker)},'alive'),500)`;
      const result = await bashTool.run(
        { command: nodeCommand(script) },
        context(controller.signal),
      );
      await new Promise((resolve) => setTimeout(resolve, 650));

      expect(result).toMatchObject({
        is_error: true,
        is_recoverable: true,
        metadata: { timedOut: false, cancelled: true },
      });
      await expect(access(marker)).rejects.toThrow();
    } finally {
      clearTimeout(timer);
      await rm(directory, { recursive: true, force: true });
    }
  });
});
