import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolContext } from '../../src/core/tool-registry/types.js';
import { editFileTool } from '../../src/tools/edit-file.js';
import { globTool } from '../../src/tools/glob.js';
import { grepTool } from '../../src/tools/grep.js';
import { readFileTool } from '../../src/tools/read-file.js';
import { writeFileTool } from '../../src/tools/write-file.js';

let root = '';

function context(): ToolContext {
  return { cwd: root, abortSignal: new AbortController().signal };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'contextweft-tools-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('ReadFile and WriteFile', () => {
  it('creates parent directories and reads line ranges from UTF-8 text', async () => {
    const written = await writeFileTool.run(
      { file_path: 'nested/file.txt', content: 'one\ntwo\nthree' },
      context(),
    );
    const read = await readFileTool.run(
      { file_path: 'nested/file.txt', offset: 2, limit: 1 },
      context(),
    );

    expect(written.is_error).toBe(false);
    expect(read).toMatchObject({ content: 'two', is_error: false });
    expect(await readFile(path.join(root, 'nested/file.txt'), 'utf8')).toBe('one\ntwo\nthree');
  });

  it('strips BOM and rejects binary or unbounded large files', async () => {
    await writeFile(path.join(root, 'bom.txt'), `\uFEFFhello`);
    await writeFile(path.join(root, 'binary.bin'), Buffer.from([0, 1, 2]));
    await writeFile(path.join(root, 'large.txt'), 'x'.repeat(51 * 1024));

    expect(await readFileTool.run({ file_path: 'bom.txt' }, context())).toMatchObject({
      content: 'hello',
      is_error: false,
    });
    expect(await readFileTool.run({ file_path: 'binary.bin' }, context())).toMatchObject({
      is_error: true,
      is_recoverable: false,
    });
    expect(await readFileTool.run({ file_path: 'large.txt' }, context())).toMatchObject({
      is_error: true,
      is_recoverable: true,
    });
  });

  it('cleans its temporary file when an atomic replacement fails', async () => {
    await mkdir(path.join(root, 'occupied'));

    const result = await writeFileTool.run(
      { file_path: 'occupied', content: 'must not replace a directory' },
      context(),
    );

    expect(result.is_error).toBe(true);
    expect((await stat(path.join(root, 'occupied'))).isDirectory()).toBe(true);
    expect(await readdir(root)).toEqual(['occupied']);
  });
});

describe('EditFile', () => {
  it('requires a unique match and preserves BOM plus CRLF style', async () => {
    await writeFile(path.join(root, 'file.txt'), `\uFEFFone\r\ntwo\r\n`);
    const edited = await editFileTool.run(
      { file_path: 'file.txt', old_string: 'two', new_string: 'second\nline' },
      context(),
    );

    expect(edited.is_error).toBe(false);
    expect(await readFile(path.join(root, 'file.txt'), 'utf8')).toBe(
      `\uFEFFone\r\nsecond\r\nline\r\n`,
    );

    await writeFile(path.join(root, 'duplicates.txt'), 'same same');
    expect(
      await editFileTool.run(
        { file_path: 'duplicates.txt', old_string: 'same', new_string: 'new' },
        context(),
      ),
    ).toMatchObject({ is_error: true, is_recoverable: true });
  });
});

describe('Glob and Grep', () => {
  it('finds matching files as normalized absolute paths', async () => {
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'a.ts'), 'const value = 1;');
    await writeFile(path.join(root, 'src', 'b.js'), 'const value = 2;');

    const result = await globTool.run({ pattern: '**/*.ts' }, context());
    expect(result.is_error).toBe(false);
    expect(result.content).toContain(path.join(root, 'src', 'a.ts'));
    expect(result.content).not.toContain('b.js');
  });

  it('searches regex matches with a glob filter and context lines', async () => {
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'a.ts'), 'before\nconst target = 1;\nafter\n');
    await writeFile(path.join(root, 'src', 'b.js'), 'const target = 2;\n');

    const result = await grepTool.run(
      { pattern: 'target\\s*=', glob: '**/*.ts', context: 1 },
      context(),
    );

    expect(result.is_error).toBe(false);
    expect(result.content).toContain('a.ts:2:const target = 1;');
    expect(result.content).toContain('a.ts-1-before');
    expect(result.content).not.toContain('b.js');
  });
});
