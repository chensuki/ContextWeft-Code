import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fastGlob from 'fast-glob';
import { z } from 'zod';
import { createZodValidator } from '../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../core/tool-registry/types.js';
import type { ToolResult } from '../core/types.js';
import { TOOL_RESULT_SCHEMA, toolFailure, toolSuccess, truncateResult } from './_utils.js';
import { resolveToolPath } from './path-utils.js';
import { readTextFile } from './text-utils.js';

const INPUT_SCHEMA = z.object({
  pattern: z.string(),
  cwd: z.string().optional(),
  glob: z.string().optional(),
  context: z.number().int().min(0).optional(),
});
type GrepInput = z.infer<typeof INPUT_SCHEMA>;

function rgArguments(input: GrepInput): readonly string[] {
  return [
    '--line-number',
    '--with-filename',
    '--color=never',
    '--context',
    String(input.context ?? 0),
    ...(input.glob ? ['--glob', input.glob] : []),
    '--',
    input.pattern,
    '.',
  ];
}

function runRipgrep(input: GrepInput, cwd: string, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn('rg', rgArguments(input), {
        cwd,
        windowsHide: true,
        signal,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      resolve(null);
      return;
    }
    const chunks: Buffer[] = [];
    let settled = false;
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      if (signal.aborted) reject(signal.reason ?? error);
      else resolve(null);
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      resolve(code === 0 || code === 1 ? Buffer.concat(chunks).toString('utf8') : null);
    });
  });
}

function formatFileMatches(
  relative: string,
  text: string,
  pattern: RegExp,
  context: number,
): string[] {
  const lines = text.split(/\r?\n/);
  const selected = new Set<number>();
  const matches = new Set<number>();
  for (const [index, line] of lines.entries()) {
    if (!pattern.test(line)) continue;
    matches.add(index);
    for (
      let current = Math.max(0, index - context);
      current <= Math.min(lines.length - 1, index + context);
      current += 1
    ) {
      selected.add(current);
    }
  }
  return [...selected]
    .sort((left, right) => left - right)
    .map(
      (index) =>
        `${relative}${matches.has(index) ? ':' : '-'}${index + 1}${matches.has(index) ? ':' : '-'}${lines[index]}`,
    );
}

async function nodeSearch(input: GrepInput, cwd: string): Promise<string> {
  const pattern = new RegExp(input.pattern);
  const files = await fastGlob(input.glob ?? '**/*', {
    cwd,
    absolute: true,
    onlyFiles: true,
    dot: true,
    ignore: ['**/.git/**', '**/node_modules/**', '**/coverage/**', '**/dist/**'],
  });
  const output: string[] = [];
  for (const filePath of files.sort()) {
    try {
      const file = await readTextFile(filePath);
      output.push(
        ...formatFileMatches(path.relative(cwd, filePath), file.text, pattern, input.context ?? 0),
      );
    } catch {
      // Binary and unreadable files are intentionally skipped during repository search.
    }
  }
  return output.join('\n');
}

async function runGrep(input: GrepInput, context: ToolContext): Promise<ToolResult> {
  try {
    const cwd = resolveToolPath(context.cwd, input.cwd ?? '.');
    new RegExp(input.pattern);
    const native = await runRipgrep(input, cwd, context.abortSignal);
    const output = native ?? (await nodeSearch(input, cwd));
    return toolSuccess(truncateResult(output || 'No matches'));
  } catch (error) {
    return toolFailure(error);
  }
}

export const grepTool: Tool = {
  spec: {
    name: 'Grep',
    description: 'Searches file contents using a regex with optional file filtering and context.',
    input: createZodValidator(INPUT_SCHEMA),
    outputSchema: TOOL_RESULT_SCHEMA,
    source: 'builtin',
  },
  run: (input, context) => runGrep(input as GrepInput, context),
};
