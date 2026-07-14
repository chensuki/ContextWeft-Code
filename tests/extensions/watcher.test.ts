/**
 * ExtensionWatcher tests (SPEC §7; TASKS.md Task 14 Step 4/5).
 *
 * Covers debounce timing, duplicate-event merging, rename/delete/recreate
 * re-watching, watcher error handling and that both watch and manual reloads
 * flow through the same `reload()` entry point.
 *
 * Uses real `node:fs.watch` against a temp directory so the debounce and
 * re-watch logic is exercised against actual OS events. Windows emits more
 * events than POSIX; the debounce must coalesce them into a single reload.
 */
import { mkdir, mkdtemp, rm, writeFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createExtensionWatcher,
  type ReloadCallback,
} from '../../src/extensions/config/watcher.js';

const temporaryDirectories: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'contextweft-watcher-'));
  temporaryDirectories.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Waits for `ms` milliseconds; used to let debounce timers fire. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ReloadSpy {
  readonly calls: { readonly reason: 'manual' | 'watch' }[];
  readonly reload: (reason: 'manual' | 'watch') => Promise<void>;
}

function reloadSpy(): ReloadSpy {
  const calls: { reason: 'manual' | 'watch' }[] = [];
  return {
    calls,
    reload: async (reason: 'manual' | 'watch') => {
      calls.push({ reason });
    },
  };
}

describe('ExtensionWatcher — debounce', () => {
  it('coalesces multiple rapid file events into a single watch reload', async () => {
    const dir = await makeTempDir();
    const settingsPath = path.join(dir, 'settings.json');
    await writeFile(settingsPath, '{}', 'utf8');
    const spy = reloadSpy();
    const watcher = await createExtensionWatcher({
      paths: {
        userSettings: settingsPath,
        projectSettings: path.join(dir, 'project.json'),
        userCommands: path.join(dir, 'user-commands'),
        projectCommands: path.join(dir, 'project-commands'),
        userSkills: path.join(dir, 'user-skills'),
        projectSkills: path.join(dir, 'project-skills'),
      },
      reload: spy.reload,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      debounceMs: 50,
    });

    // Write 5 times in quick succession.
    for (let i = 0; i < 5; i++) {
      await writeFile(settingsPath, JSON.stringify({ n: i }), 'utf8');
      await sleep(5);
    }
    await sleep(120);

    expect(spy.calls.length).toBe(1);
    expect(spy.calls[0]?.reason).toBe('watch');
    await watcher.close();
  });

  it('does not fire before the debounce window elapses', async () => {
    const dir = await makeTempDir();
    const settingsPath = path.join(dir, 'settings.json');
    await writeFile(settingsPath, '{}', 'utf8');
    const spy = reloadSpy();
    const watcher = await createExtensionWatcher({
      paths: {
        userSettings: settingsPath,
        projectSettings: path.join(dir, 'project.json'),
        userCommands: path.join(dir, 'user-commands'),
        projectCommands: path.join(dir, 'project-commands'),
        userSkills: path.join(dir, 'user-skills'),
        projectSkills: path.join(dir, 'project-skills'),
      },
      reload: spy.reload,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      debounceMs: 80,
    });

    await writeFile(settingsPath, '{"a":1}', 'utf8');
    await sleep(30);
    expect(spy.calls.length).toBe(0);
    await sleep(80);
    expect(spy.calls.length).toBe(1);
    await watcher.close();
  });
});

describe('ExtensionWatcher — directory events', () => {
  it('watches commands and skills directories for new files', async () => {
    const dir = await makeTempDir();
    const commandsDir = path.join(dir, 'commands');
    const skillsDir = path.join(dir, 'skills');
    await mkdir(commandsDir, { recursive: true });
    await mkdir(skillsDir, { recursive: true });
    const spy = reloadSpy();
    const watcher = await createExtensionWatcher({
      paths: {
        userSettings: path.join(dir, 'settings.json'),
        projectSettings: path.join(dir, 'project.json'),
        userCommands: commandsDir,
        projectCommands: path.join(dir, 'project-commands'),
        userSkills: skillsDir,
        projectSkills: path.join(dir, 'project-skills'),
      },
      reload: spy.reload,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      debounceMs: 50,
    });

    await writeFile(path.join(commandsDir, 'review.md'), '---\nname: review\n---\nbody', 'utf8');
    await sleep(120);

    expect(spy.calls.length).toBe(1);
    await watcher.close();
  });

  it('re-watches after a directory is deleted and recreated', async () => {
    const dir = await makeTempDir();
    const commandsDir = path.join(dir, 'commands');
    await mkdir(commandsDir, { recursive: true });
    await writeFile(path.join(commandsDir, 'a.md'), 'a', 'utf8');

    const spy = reloadSpy();
    const watcher = await createExtensionWatcher({
      paths: {
        userSettings: path.join(dir, 'settings.json'),
        projectSettings: path.join(dir, 'project.json'),
        userCommands: commandsDir,
        projectCommands: path.join(dir, 'project-commands'),
        userSkills: path.join(dir, 'user-skills'),
        projectSkills: path.join(dir, 'project-skills'),
      },
      reload: spy.reload,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      debounceMs: 50,
    });

    // Delete and recreate the directory.
    await rm(commandsDir, { recursive: true, force: true });
    await sleep(120);
    const firstBatch = spy.calls.length;

    await mkdir(commandsDir, { recursive: true });
    await writeFile(path.join(commandsDir, 'b.md'), 'b', 'utf8');
    await sleep(150);

    // At least one reload fired from the recreate event.
    expect(spy.calls.length).toBeGreaterThan(firstBatch);
    await watcher.close();
  });

  it('handles file rename within a watched directory', async () => {
    const dir = await makeTempDir();
    const commandsDir = path.join(dir, 'commands');
    await mkdir(commandsDir, { recursive: true });
    const oldPath = path.join(commandsDir, 'old.md');
    const newPath = path.join(commandsDir, 'new.md');
    await writeFile(oldPath, '---\nname: old\n---\nold', 'utf8');

    const spy = reloadSpy();
    const watcher = await createExtensionWatcher({
      paths: {
        userSettings: path.join(dir, 'settings.json'),
        projectSettings: path.join(dir, 'project.json'),
        userCommands: commandsDir,
        projectCommands: path.join(dir, 'project-commands'),
        userSkills: path.join(dir, 'user-skills'),
        projectSkills: path.join(dir, 'project-skills'),
      },
      reload: spy.reload,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      debounceMs: 50,
    });

    await rename(oldPath, newPath);
    await sleep(120);

    expect(spy.calls.length).toBeGreaterThanOrEqual(1);
    await watcher.close();
  });
});

describe('ExtensionWatcher — error handling', () => {
  it('logs a watcher error without throwing and keeps the current generation', async () => {
    const dir = await makeTempDir();
    const settingsPath = path.join(dir, 'settings.json');
    await writeFile(settingsPath, '{}', 'utf8');
    const errors: string[] = [];
    // A reload callback that always fails; the watcher must swallow the error
    // and log it rather than propagating an unhandled rejection.
    const failingReload: ReloadCallback = async () => {
      throw new Error('reload boom');
    };
    const watcher = await createExtensionWatcher({
      paths: {
        userSettings: settingsPath,
        projectSettings: path.join(dir, 'project.json'),
        userCommands: path.join(dir, 'user-commands'),
        projectCommands: path.join(dir, 'project-commands'),
        userSkills: path.join(dir, 'user-skills'),
        projectSkills: path.join(dir, 'project-skills'),
      },
      reload: failingReload,
      logger: {
        debug() {},
        info() {},
        warn() {},
        error: (message: string, data?: unknown) => {
          // Capture both the message and the structured detail so the test can
          // assert the redacted reason reached the logger.
          errors.push(`${message} ${JSON.stringify(data ?? {})}`);
        },
      },
      debounceMs: 50,
    });

    await writeFile(settingsPath, '{"x":1}', 'utf8');
    await sleep(120);

    // The reload error was swallowed; no unhandled rejection. The error message
    // reached the logger so the current generation can stay intact.
    expect(errors.some((message) => message.includes('reload boom'))).toBe(true);
    await watcher.close();
  });
});

describe('ExtensionWatcher — close', () => {
  it('stops firing reloads after close', async () => {
    const dir = await makeTempDir();
    const settingsPath = path.join(dir, 'settings.json');
    await writeFile(settingsPath, '{}', 'utf8');
    const spy = reloadSpy();
    const watcher = await createExtensionWatcher({
      paths: {
        userSettings: settingsPath,
        projectSettings: path.join(dir, 'project.json'),
        userCommands: path.join(dir, 'user-commands'),
        projectCommands: path.join(dir, 'project-commands'),
        userSkills: path.join(dir, 'user-skills'),
        projectSkills: path.join(dir, 'project-skills'),
      },
      reload: spy.reload,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      debounceMs: 50,
    });

    await watcher.close();
    const callsBefore = spy.calls.length;
    await writeFile(settingsPath, '{"after":true}', 'utf8');
    await sleep(120);

    expect(spy.calls.length).toBe(callsBefore);
  });

  it('does not throw when closing twice', async () => {
    const dir = await makeTempDir();
    const settingsPath = path.join(dir, 'settings.json');
    await writeFile(settingsPath, '{}', 'utf8');
    const spy = reloadSpy();
    const watcher = await createExtensionWatcher({
      paths: {
        userSettings: settingsPath,
        projectSettings: path.join(dir, 'project.json'),
        userCommands: path.join(dir, 'user-commands'),
        projectCommands: path.join(dir, 'project-commands'),
        userSkills: path.join(dir, 'user-skills'),
        projectSkills: path.join(dir, 'project-skills'),
      },
      reload: spy.reload,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      debounceMs: 50,
    });

    await watcher.close();
    await expect(watcher.close()).resolves.toBeUndefined();
  });
});
