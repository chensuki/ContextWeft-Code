import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolContext } from '../../src/core/tool-registry/types.js';
import { grepTool } from '../../src/tools/grep.js';

let root = '';

function context(): ToolContext {
  return { cwd: root, abortSignal: new AbortController().signal };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'contextweft-grep-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('Grep', () => {
  it('falls back to the Node search when ripgrep is unavailable', async () => {
    // Force PATH empty so `rg` cannot be found → runRipgrep resolves null → nodeSearch runs.
    const savedPath = process.env.PATH;
    process.env.PATH = '';
    try {
      await mkdir(path.join(root, 'src'));
      await writeFile(path.join(root, 'src', 'a.ts'), 'const target = 1;\n');
      await writeFile(path.join(root, 'src', 'b.ts'), 'other\nconst target = 2;\n');

      const result = await grepTool.run({ pattern: 'target\\s*=' }, context());

      expect(result.is_error).toBe(false);
      expect(result.content).toContain('a.ts');
      expect(result.content).toContain('target = 1');
      expect(result.content).toContain('target = 2');
    } finally {
      process.env.PATH = savedPath;
    }
  });

  it('reports No matches when nothing matches the pattern', async () => {
    await writeFile(path.join(root, 'a.txt'), 'hello world\n');
    const result = await grepTool.run({ pattern: 'zzzznotfound' }, context());
    expect(result).toMatchObject({ is_error: false, content: 'No matches' });
  });

  it('rejects an invalid regex as a structured error', async () => {
    const result = await grepTool.run({ pattern: '(' }, context());
    expect(result.is_error).toBe(true);
    // Invalid regex is a caller error; grep.ts routes non-ToolOperation errors
    // through toolFailure which marks them non-recoverable.
    expect(result.is_recoverable).toBe(false);
  });

  it('truncates a large result set with a head/tail marker', async () => {
    // Generate enough matching content to exceed the 5000-char truncation limit.
    await mkdir(path.join(root, 'src'));
    const filler = 'const MATCH_line = 1;\n'.repeat(20);
    for (let index = 0; index < 15; index += 1) {
      await writeFile(path.join(root, 'src', `f${index}.ts`), filler);
    }
    const result = await grepTool.run({ pattern: 'MATCH_line', glob: '**/*.ts' }, context());
    expect(result.is_error).toBe(false);
    // Truncation marker present and the head of the result is retained.
    expect(result.content).toMatch(/\[truncated \d+ chars\]/);
    expect(result.content).toContain('MATCH_line');
  });

  it('honors a glob filter to exclude non-matching files', async () => {
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'a.ts'), 'needle here\n');
    await writeFile(path.join(root, 'src', 'b.js'), 'needle here\n');
    const result = await grepTool.run({ pattern: 'needle', glob: '**/*.ts' }, context());
    expect(result.content).toContain('a.ts');
    expect(result.content).not.toContain('b.js');
  });

  it('emits context lines around matches via the Node fallback', async () => {
    const savedPath = process.env.PATH;
    process.env.PATH = '';
    try {
      await writeFile(
        path.join(root, 'a.txt'),
        'line1\nline2\nneedle\nline4\nline5\n',
      );
      const result = await grepTool.run({ pattern: 'needle', context: 1 }, context());
      expect(result.is_error).toBe(false);
      // context=1 means one line before (line2) and one after (line4) the match on line3.
      expect(result.content).toContain('a.txt:3:needle');
      expect(result.content).toContain('a.txt-2-line2');
      expect(result.content).toContain('a.txt-4-line4');
    } finally {
      process.env.PATH = savedPath;
    }
  });
});
