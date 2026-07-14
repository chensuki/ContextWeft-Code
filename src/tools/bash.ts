import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { createZodValidator } from '../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../core/tool-registry/types.js';
import type { ToolResult } from '../core/types.js';
import { TOOL_RESULT_SCHEMA, toolFailure } from './_utils.js';

const MAX_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_BASH_TIMEOUT_MS = 30_000;
const INPUT_SCHEMA = z.object({
  command: z.string().min(1),
  timeout: z.number().int().positive().max(DEFAULT_BASH_TIMEOUT_MS).optional(),
});
type BashInput = z.infer<typeof INPUT_SCHEMA>;

class BoundedOutput {
  readonly #half = Math.floor(MAX_OUTPUT_BYTES / 2);
  #head = Buffer.alloc(0);
  #tail = Buffer.alloc(0);
  #total = 0;

  append(chunk: Buffer): void {
    this.#total += chunk.length;
    const headSpace = Math.max(0, this.#half - this.#head.length);
    const headPart = chunk.subarray(0, headSpace);
    const tailPart = chunk.subarray(headPart.length);
    this.#head = Buffer.concat([this.#head, headPart]);
    this.#tail = Buffer.concat([this.#tail, tailPart]).subarray(-this.#half);
  }

  toString(): string {
    if (this.#total <= MAX_OUTPUT_BYTES) return Buffer.concat([this.#head, this.#tail]).toString();
    const omitted = this.#total - this.#head.length - this.#tail.length;
    return `${this.#head.toString()}\n...[truncated ${omitted} bytes]...\n${this.#tail.toString()}`;
  }
}

/** Returns a copied process environment with credential-like variables removed. */
export function sanitizedEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !/(API_KEY|TOKEN|SECRET|PASSWORD)$/i.test(name)),
  );
}

function terminateProcess(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      child.kill('SIGTERM');
    }
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

function resultFromExit(
  output: BoundedOutput,
  code: number | null,
  signal: NodeJS.Signals | null,
  timedOut: boolean,
  cancelled: boolean,
): ToolResult {
  const failed = code !== 0 || signal !== null || timedOut || cancelled;
  const fallback = timedOut
    ? 'Command timed out'
    : cancelled
      ? 'Command cancelled'
      : `Command exited with code ${String(code)}`;
  return {
    content: output.toString() || (failed ? fallback : ''),
    is_error: failed,
    is_recoverable: failed,
    metadata: { exitCode: code, signal, timedOut, cancelled },
  };
}

function executeCommand(input: BashInput, context: ToolContext): Promise<ToolResult> {
  return new Promise((resolve, reject) => {
    const output = new BoundedOutput();
    const child = spawn(input.command, {
      cwd: context.cwd,
      shell: true,
      env: sanitizedEnvironment(process.env),
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    let timedOut = false;
    let cancelled = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      terminateProcess(child);
    }, input.timeout ?? DEFAULT_BASH_TIMEOUT_MS);
    const onAbort = (): void => {
      cancelled = true;
      terminateProcess(child);
    };
    context.abortSignal.addEventListener('abort', onAbort, { once: true });
    if (context.abortSignal.aborted) onAbort();
    child.stdout?.on('data', (chunk: Buffer) => output.append(chunk));
    child.stderr?.on('data', (chunk: Buffer) => output.append(chunk));
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(timeout);
      context.abortSignal.removeEventListener('abort', onAbort);
      resolve(resultFromExit(output, code, signal, timedOut, cancelled));
    });
  });
}

async function runBash(input: BashInput, context: ToolContext): Promise<ToolResult> {
  try {
    return await executeCommand(input, context);
  } catch (error) {
    return toolFailure(error);
  }
}

export const bashTool: Tool = {
  spec: {
    name: 'Bash',
    description: 'Executes a shell command with safety checks, cancellation, and bounded output.',
    input: createZodValidator(INPUT_SCHEMA),
    outputSchema: TOOL_RESULT_SCHEMA,
    source: 'builtin',
  },
  run: (input, context) => runBash(input as BashInput, context),
};
