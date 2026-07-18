// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { render } from 'ink';
import { afterEach, describe, expect, it } from 'vitest';
import { ToolRegistryBuilder } from '../../src/core/tool-registry/index.js';
import { App } from '../../src/tui/app.js';

class TestOutput extends EventEmitter {
  readonly columns = 100;
  readonly rows = 30;
  readonly isTTY = true;
  readonly chunks: string[] = [];
  readonly destroyed = false;
  readonly writableEnded = false;

  write(chunk: string | Uint8Array): boolean {
    this.chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }
}

class TestInput extends EventEmitter {
  readonly isTTY = true;
  private data: string | null = null;

  write(data: string): void {
    this.data = data;
    this.emit('readable');
  }

  read(): string | null {
    const data = this.data;
    this.data = null;
    return data;
  }

  setEncoding(): void {}
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
}

const activeInstances: Array<ReturnType<typeof render>> = [];

afterEach(() => {
  for (const instance of activeInstances.splice(0)) {
    instance.unmount();
    instance.cleanup();
  }
});

function flushRender(milliseconds = 50): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('static conversation history', () => {
  it('does not redraw completed history when only the input changes', async () => {
    const stdout = new TestOutput();
    const stderr = new TestOutput();
    const stdin = new TestInput();
    const toolRegistry = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
    }).build();
    const instance = render(
      <App
        llmClient={{
          async *stream() {
            yield { type: 'text_delta', text: 'stable-answer' } as const;
            yield { type: 'content_block_stop', index: 0 } as const;
          },
        }}
        toolRegistry={toolRegistry}
        systemPrompt="system"
        cwd={process.cwd()}
      />,
      {
        stdin: stdin as unknown as NodeJS.ReadStream,
        stdout: stdout as unknown as NodeJS.WriteStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
        debug: false,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );
    activeInstances.push(instance);

    await flushRender();
    stdin.write('hello');
    await flushRender();
    stdin.write('\r');
    await flushRender(150);
    expect(stdout.chunks.join('')).toContain('stable-answer');

    stdout.chunks.length = 0;
    stdin.write('x');
    await flushRender();

    expect(stdout.chunks.join('')).not.toContain('stable-answer');
  });
});
