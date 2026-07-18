import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { createZodValidator } from '../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../core/tool-registry/types.js';
import type { ToolResult } from '../core/types.js';
import { resolveGitBashPath } from '../lib/git-bash.js';
import { terminateProcessTree } from '../lib/process-tree.js';
import { TOOL_RESULT_SCHEMA, ToolOperationError, toolFailure } from './_utils.js';

const MAX_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_BASH_TIMEOUT_MS = 30_000;
const INPUT_SCHEMA = z.object({
  command: z.string().min(1),
  timeout: z.number().int().positive().max(DEFAULT_BASH_TIMEOUT_MS).optional(),
});
type BashInput = z.infer<typeof INPUT_SCHEMA>;

function decodeHead(buffer: Buffer): string {
  return new StringDecoder('utf8').write(buffer);
}

function decodeTail(buffer: Buffer): string {
  let offset = 0;
  while (offset < buffer.length) {
    const byte = buffer[offset];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    offset += 1;
  }
  return buffer.subarray(offset).toString('utf8');
}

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
    return `${decodeHead(this.#head)}\n...[truncated ${omitted} bytes]...\n${decodeTail(this.#tail)}`;
  }
}

/** Returns a copied process environment with credential-like variables removed. */
export function sanitizedEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !/(API_KEY|TOKEN|SECRET|PASSWORD)$/i.test(name)),
  );
}

/** Resolves the required Windows Bash while preserving a recoverable ToolResult. */
function resolveWindowsBash(env: NodeJS.ProcessEnv): string {
  try {
    return resolveGitBashPath(env);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Git Bash is required on Windows';
    throw new ToolOperationError(message, true);
  }
}

function terminateProcess(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return Promise.resolve();
  return terminateProcessTree(child.pid, () => child.kill('SIGTERM'));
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
    const env = sanitizedEnvironment(process.env);
    const common = {
      cwd: context.cwd,
      env,
      windowsHide: true,
      detached: true,
    } as const;
    const child =
      process.platform === 'win32'
        ? spawn(resolveWindowsBash(env), ['-lc', input.command], common)
        : spawn(input.command, { ...common, shell: true });
    let timedOut = false;
    let cancelled = false;
    let termination: Promise<void> | undefined;
    const requestTermination = (): void => {
      termination ??= terminateProcess(child);
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      requestTermination();
    }, input.timeout ?? DEFAULT_BASH_TIMEOUT_MS);
    const onAbort = (): void => {
      cancelled = true;
      requestTermination();
    };
    context.abortSignal.addEventListener('abort', onAbort, { once: true });
    if (context.abortSignal.aborted) onAbort();
    child.stdout?.on('data', (chunk: Buffer) => output.append(chunk));
    child.stderr?.on('data', (chunk: Buffer) => output.append(chunk));
    child.once('error', reject);
    child.once('close', async (code, signal) => {
      clearTimeout(timeout);
      context.abortSignal.removeEventListener('abort', onAbort);
      await termination;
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
