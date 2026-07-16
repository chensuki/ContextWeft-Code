import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CommandParseError } from '../../../src/extensions/commands/parser.js';
import { loadMarkdownCommands } from '../../../src/extensions/commands/markdown-loader.js';
import {
  BUILTIN_COMMAND_NAMES,
  createCommandRegistry,
} from '../../../src/extensions/commands/registry.js';
import type {
  CommandArgumentValues,
  LoadedMarkdownCommand,
} from '../../../src/extensions/commands/markdown-loader.js';

const temporaryDirectories: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'contextweft-commands-'));
  temporaryDirectories.push(dir);
  return dir;
}

async function writeCommand(dir: string, name: string, body: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${name}.md`);
  await writeFile(path, body, 'utf8');
  return path;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

describe('loadMarkdownCommands', () => {
  it('parses frontmatter and body of a markdown command', async () => {
    const userDir = await makeTempDir();
    await writeCommand(
      userDir,
      'review',
      '---\nname: review\ndescription: Review files\nargumentHint: "<path> [--focus security]"\n---\nReview {{path}}.\n',
    );

    const commands = await loadMarkdownCommands({ userCommands: userDir, projectCommands: '' });
    expect(commands).toHaveLength(1);
    const review = commands[0] as LoadedMarkdownCommand;
    expect(review.frontmatter).toEqual({
      name: 'review',
      description: 'Review files',
      argumentHint: '<path> [--focus security]',
    });
    expect(review.body).toContain('Review {{path}}.');
  });

  it('treats an empty directory as no commands', async () => {
    const commands = await loadMarkdownCommands({ userCommands: '', projectCommands: '' });
    expect(commands).toEqual([]);
  });

  it('rejects invalid YAML frontmatter', async () => {
    const dir = await makeTempDir();
    await writeCommand(dir, 'review', '---\nname: review\n  bad-indent: : :\n---\nbody\n');
    let thrown: unknown;
    try {
      await loadMarkdownCommands({ userCommands: dir, projectCommands: '' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CommandParseError);
    expect(String(thrown)).toContain('review.md');
    expect(String(thrown)).not.toContain('bad-indent');
  });

  it('requires name and description in frontmatter', async () => {
    const dir = await makeTempDir();
    await writeCommand(dir, 'review', '---\ndescription: Review\n---\nbody\n');
    await expect(loadMarkdownCommands({ userCommands: dir, projectCommands: '' })).rejects.toThrow(
      CommandParseError,
    );
  });

  it('requires directory name to equal frontmatter name', async () => {
    const dir = await makeTempDir();
    await writeCommand(dir, 'review', '---\nname: other\ndescription: Other\n---\nbody\n');
    let thrown: unknown;
    try {
      await loadMarkdownCommands({ userCommands: dir, projectCommands: '' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CommandParseError);
    expect(String(thrown)).toContain('review');
  });

  it('rejects a command name outside the identifier grammar', async () => {
    const dir = await makeTempDir();
    await writeCommand(dir, 'review', '---\nname: Bad Name!\ndescription: Bad\n---\nbody\n');
    await expect(loadMarkdownCommands({ userCommands: dir, projectCommands: '' })).rejects.toThrow(
      CommandParseError,
    );
  });

  it('rejects a body larger than 64KiB', async () => {
    const dir = await makeTempDir();
    const oversized = 'a'.repeat(64 * 1024 + 1);
    await writeCommand(
      dir,
      'review',
      `---\nname: review\ndescription: Review\n---\n${oversized}\n`,
    );
    await expect(loadMarkdownCommands({ userCommands: dir, projectCommands: '' })).rejects.toThrow(
      CommandParseError,
    );
  });

  it('rejects a missing template variable during expansion', async () => {
    const dir = await makeTempDir();
    await writeCommand(
      dir,
      'review',
      '---\nname: review\ndescription: Review\n---\nReview {{path}}.\n',
    );
    const commands = await loadMarkdownCommands({ userCommands: dir, projectCommands: '' });
    const review = commands[0] as LoadedMarkdownCommand;
    expect(() => review.expand({ positionals: [], named: {}, args: '' })).toThrow(
      CommandParseError,
    );
  });

  it('expands template variables using parsed arguments', () => {
    const review: LoadedMarkdownCommand = {
      filePath: '/fixture/review.md',
      frontmatter: { name: 'review', description: 'Review' },
      body: 'Review {{1}} focus {{focus}}.',
      expand: (values: CommandArgumentValues) =>
        `Review ${values.positionals[0]} focus ${values.named.focus}.`,
    };
    expect(
      review.expand({ positionals: ['src/a.ts'], named: { focus: 'sec' }, args: 'src/a.ts' }),
    ).toBe('Review src/a.ts focus sec.');
  });
});

describe('createCommandRegistry', () => {
  it('lists builtin commands and markdown commands from both levels', async () => {
    const userDir = await makeTempDir();
    const projectDir = await makeTempDir();
    await writeCommand(
      userDir,
      'summarize',
      '---\nname: summarize\ndescription: Summarize\n---\nSummarize {{args}}.\n',
    );
    await writeCommand(
      projectDir,
      'review',
      '---\nname: review\ndescription: Review\n---\nReview {{args}}.\n',
    );

    const registry = await createCommandRegistry({
      userCommands: userDir,
      projectCommands: projectDir,
      allowCommandOverrides: [],
    });

    const names = registry
      .list()
      .map((command) => command.name)
      .sort();
    expect(names).toContain('review');
    expect(names).toContain('summarize');
    expect(names).toEqual(expect.arrayContaining([...BUILTIN_COMMAND_NAMES]));
  });

  it('project level overrides user level for the same command name', async () => {
    const userDir = await makeTempDir();
    const projectDir = await makeTempDir();
    await writeCommand(
      userDir,
      'review',
      '---\nname: review\ndescription: User\n---\nUser {{args}}.\n',
    );
    await writeCommand(
      projectDir,
      'review',
      '---\nname: review\ndescription: Project\n---\nProject {{args}}.\n',
    );

    const registry = await createCommandRegistry({
      userCommands: userDir,
      projectCommands: projectDir,
      allowCommandOverrides: [],
    });

    const review = registry.get('review');
    expect(review?.description).toBe('Project');
    expect(registry.markdownCommands().get('review')?.body).toContain('Project {{args}}.');
  });

  it('rejects a markdown command that overrides a builtin without authorization', async () => {
    const projectDir = await makeTempDir();
    const builtinName = BUILTIN_COMMAND_NAMES[0] as string;
    await writeCommand(
      projectDir,
      builtinName,
      `---\nname: ${builtinName}\ndescription: Override\n---\nbody\n`,
    );

    await expect(
      createCommandRegistry({
        userCommands: '',
        projectCommands: projectDir,
        allowCommandOverrides: [],
      }),
    ).rejects.toThrow(CommandParseError);
  });

  it('allows overriding a builtin only when listed in allowCommandOverrides', async () => {
    const projectDir = await makeTempDir();
    const builtinName = BUILTIN_COMMAND_NAMES[0] as string;
    await writeCommand(
      projectDir,
      builtinName,
      `---\nname: ${builtinName}\ndescription: Override\n---\nbody\n`,
    );

    const registry = await createCommandRegistry({
      userCommands: '',
      projectCommands: projectDir,
      allowCommandOverrides: [builtinName],
    });

    expect(registry.get(builtinName)?.description).toBe('Override');
  });

  it('user level cannot override a builtin even when project allows it', async () => {
    const userDir = await makeTempDir();
    const builtinName = BUILTIN_COMMAND_NAMES[0] as string;
    await writeCommand(
      userDir,
      builtinName,
      `---\nname: ${builtinName}\ndescription: User override\n---\nbody\n`,
    );

    await expect(
      createCommandRegistry({
        userCommands: userDir,
        projectCommands: '',
        allowCommandOverrides: [builtinName],
      }),
    ).rejects.toThrow(CommandParseError);
  });

  it('rejects duplicate command names within the same level', async () => {
    const userDir = await makeTempDir();
    await writeCommand(userDir, 'review', '---\nname: shared\ndescription: First\n---\nbody\n');
    await writeCommand(userDir, 'second', '---\nname: shared\ndescription: Second\n---\nbody\n');

    await expect(
      createCommandRegistry({
        userCommands: userDir,
        projectCommands: '',
        allowCommandOverrides: [],
      }),
    ).rejects.toThrow(CommandParseError);
  });

  it('get returns undefined for an unknown command', async () => {
    const registry = await createCommandRegistry({
      userCommands: '',
      projectCommands: '',
      allowCommandOverrides: [],
    });
    expect(registry.get('does-not-exist')).toBeUndefined();
  });
});
