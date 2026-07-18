import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildHookEnvironment } from '../../../src/extensions/hooks/environment.js';
import { createHookRegistry } from '../../../src/extensions/hooks/loader.js';
import {
  createHookRunner,
  runHook,
  type HookRunnerDependencies,
} from '../../../src/extensions/hooks/runner.js';
import {
  HookExecutionError,
  type HookDefinition,
  type HookEventPayload,
  type HookRegistryView,
} from '../../../src/extensions/hooks/types.js';

vi.setConfig({ testTimeout: 30_000 });

const FIXTURE = join(process.cwd(), 'tests', 'fixtures', 'hooks', 'hook-runner.mjs');
const temporaryDirectories: string[] = [];

function shellPath(path: string): string {
  return process.platform === 'win32' ? path.replaceAll('\\', '/') : path;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function makeCwd(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'contextweft-hooks-'));
  temporaryDirectories.push(dir);
  return dir;
}

/** Builds a Hook that invokes the fixture under `node` via the platform shell. */
function hook(mode: string, overrides: Partial<HookDefinition> = {}): HookDefinition {
  const id = overrides.id ?? mode;
  const command = `"${shellPath(process.execPath)}" "${shellPath(FIXTURE)}" ${mode}`;
  return {
    id,
    event: overrides.event ?? 'PreToolUse',
    command,
    order: overrides.order ?? 0,
    ...(overrides.timeoutMs !== undefined ? { timeoutMs: overrides.timeoutMs } : {}),
  };
}

function deps(overrides: Partial<HookRunnerDependencies> = {}): HookRunnerDependencies & {
  controller: AbortController;
} {
  const controller = overrides.abortSignal
    ? ({ signal: overrides.abortSignal } as AbortController)
    : new AbortController();
  return {
    cwd: overrides.cwd ?? process.cwd(),
    env: overrides.env ?? {},
    abortSignal: controller.signal,
    controller,
  };
}

function preUsePayload(overrides: Partial<HookEventPayload> = {}): Omit<HookEventPayload, 'event'> {
  return {
    cwd: overrides.cwd ?? process.cwd(),
    ...(overrides.toolName !== undefined ? { toolName: overrides.toolName } : {}),
    ...(overrides.input !== undefined ? { input: overrides.input } : {}),
  };
}

describe('runHook exit protocol', () => {
  it.each([
    ['allow', 0, 'allowed'],
    ['block', 2, 'blocked'],
    ['invalid-json', 0, 'error'],
    ['exit-1', 1, 'error'],
  ])('normalizes %s (exit %i) to status %s', async (mode, _exit, expected) => {
    const result = await runHook(hook(mode), { event: 'PreToolUse', ...preUsePayload() }, deps());
    expect(result.status).toBe(expected);
  });

  it('returns optional context from an allow response', async () => {
    const result = await runHook(
      hook('allow-context'),
      { event: 'PreToolUse', ...preUsePayload() },
      deps(),
    );
    expect(result).toEqual({ status: 'allowed', context: 'from-fixture' });
  });

  it('surfaces the structured block reason on exit 2', async () => {
    const result = await runHook(
      hook('block'),
      { event: 'PreToolUse', ...preUsePayload() },
      deps(),
    );
    expect(result).toEqual({ status: 'blocked', reason: 'blocked by fixture' });
  });

  it('rejects non-JSON stdout as an error without echoing stdout', async () => {
    const result = await runHook(
      hook('invalid-json'),
      { event: 'PreToolUse', ...preUsePayload() },
      deps(),
    );
    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('unreachable');
    expect(result.error).toBeInstanceOf(HookExecutionError);
    expect(result.error.kind).toBe('invalid-output');
    expect(String(result.error)).not.toContain('this is not json');
  });

  it('classifies a generic non-zero exit as an exit error', async () => {
    const result = await runHook(
      hook('exit-1'),
      { event: 'PreToolUse', ...preUsePayload() },
      deps(),
    );
    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('unreachable');
    expect(result.error.kind).toBe('exit');
    expect(result.error.hookId).toBe('exit-1');
  });
});

describe('runHook bounded execution', () => {
  it('writes the redacted JSON event to the child stdin', async () => {
    const result = await runHook(
      hook('echo-stdin'),
      {
        event: 'PreToolUse',
        cwd: process.cwd(),
        toolName: 'mcp__github__search',
        input: { query: 'example', apiKey: 'must-not-reach-child' },
      },
      deps(),
    );
    expect(result).toEqual({ status: 'allowed', context: 'event=PreToolUse;apiKey=[REDACTED]' });
  });

  it.each([
    'oversized-stdout',
    'oversized-stderr',
  ])('terminates %s and reports an output-limit error', async (mode) => {
    const result = await runHook(hook(mode), { event: 'PreToolUse', ...preUsePayload() }, deps());

    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('unreachable');
    expect(result.error.kind).toBe('invalid-output');
    expect(result.error.message).toContain('output limit');
  });

  it('terminates the child on timeout and reports a redacted timeout error', async () => {
    const directory = await makeCwd();
    const marker = join(directory, 'survived.txt');
    // The fixture hangs; verify it never writes a marker file after timeout.
    const command = `"${shellPath(process.execPath)}" -e ${JSON.stringify(
      `setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(marker)},'alive'),300)`,
    )}`;
    const result = await runHook(
      { id: 'hangs', event: 'PreToolUse', command, order: 0, timeoutMs: 50 },
      { event: 'PreToolUse', ...preUsePayload({ cwd: directory }) },
      deps({ cwd: directory }),
    );
    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('unreachable');
    expect(result.error.kind).toBe('timeout');
    // Nested Codex Windows jobs reject taskkill /T; normal Windows and POSIX
    // environments still verify that the awaited termination reaps descendants.
    if (process.platform === 'win32' && process.env.CODEX_THREAD_ID !== undefined) return;
    await new Promise((resolve) => setTimeout(resolve, 450));
    const { access } = await import('node:fs/promises');
    await expect(access(marker)).rejects.toThrow();
  });

  it('terminates the child on AbortSignal and reports a cancelled error', async () => {
    const d = deps();
    const command = `"${shellPath(process.execPath)}" -e ${JSON.stringify('setTimeout(()=>{},2000)')}`;
    const pending = runHook(
      { id: 'hangs', event: 'PreToolUse', command, order: 0, timeoutMs: 5000 },
      { event: 'PreToolUse', ...preUsePayload() },
      d,
    );
    setTimeout(() => d.controller.abort(new Error('cancelled')), 50);
    const result = await pending;
    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('unreachable');
    expect(result.error.kind).toBe('cancelled');
  });
});

describe('runHook environment sanitization', () => {
  it('forwards only the minimal system env and strips credential-like variables', async () => {
    const secretEnv = {
      ...process.env,
      LLM_API_KEY: 'must-not-leak-llm',
      MCP_TOKEN: 'must-not-leak-mcp',
      MY_SECRET: 'must-not-leak-secret',
      DB_PASSWORD: 'must-not-leak-pw',
      UNRELATED_VAR: 'also-stripped',
    };
    const result = await runHook(
      hook('secret'),
      { event: 'PreToolUse', ...preUsePayload() },
      deps({ env: secretEnv }),
    );
    expect(result).toEqual({ status: 'allowed', context: 'env-clean' });
  });

  it('buildHookEnvironment keeps PATH and drops credential-like names', () => {
    const env = buildHookEnvironment({
      PATH: '/usr/bin',
      LLM_API_KEY: 'secret',
      ANTHROPIC_AUTH_TOKEN: 'token',
      UNRELATED_VAR: 'dropped',
    });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.LLM_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.UNRELATED_VAR).toBeUndefined();
  });
});

/** Builds a registry stub for orchestration tests with explicit ordering. */
function registryFrom(hooks: readonly HookDefinition[]): HookRegistryView {
  const byEvent = new Map<string, HookDefinition[]>();
  for (const h of hooks) {
    const list = byEvent.get(h.event) ?? [];
    list.push(h);
    byEvent.set(h.event, list);
  }
  return {
    forEvent: (event) => {
      const list = (byEvent.get(event) ?? []).slice();
      list.sort((a, b) =>
        a.order === b.order ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.order - b.order,
      );
      return list;
    },
    isEmpty: () => byEvent.size === 0,
  };
}

describe('createHookRunner ordering and fail policy', () => {
  it('runs Hooks in order then id and concatenates context', async () => {
    const registry = registryFrom([
      hook('allow-context', { id: 'b', event: 'PostToolUse', order: 1 }),
      hook('allow-context', { id: 'a', event: 'PostToolUse', order: 1 }),
      hook('allow-context', { id: 'z', event: 'PostToolUse', order: 0 }),
    ]);
    const runner = createHookRunner(registry, deps());
    const result = await runner.runEvent('PostToolUse', preUsePayload());
    expect(result.warnings).toEqual([]);
    // z (order 0), then a, then b (order 1, id asc).
    expect(result.context).toBe(Array.from({ length: 3 }, () => 'from-fixture').join('\n'));
  });

  it('stops remaining PreToolUse Hooks on the first block', async () => {
    const registry = registryFrom([
      hook('allow', { id: 'first', event: 'PreToolUse', order: 0 }),
      hook('block', { id: 'second', event: 'PreToolUse', order: 1 }),
      hook('allow-context', { id: 'third', event: 'PreToolUse', order: 2 }),
    ]);
    const runner = createHookRunner(registry, deps());
    const result = await runner.runEvent('PreToolUse', preUsePayload());
    expect(result.blocked?.reason).toBe('blocked by fixture');
    // Third Hook must not run: its context would otherwise be present.
    expect(result.context).toBe('');
  });

  it('stops remaining PreToolUse Hooks on the first error (fail-closed)', async () => {
    const registry = registryFrom([
      hook('exit-1', { id: 'fails', event: 'PreToolUse', order: 0 }),
      hook('allow-context', { id: 'never', event: 'PreToolUse', order: 1 }),
    ]);
    const runner = createHookRunner(registry, deps());
    const result = await runner.runEvent('PreToolUse', preUsePayload());
    expect(result.error).toBeInstanceOf(HookExecutionError);
    expect(result.context).toBe('');
  });

  it('downgrades non-PreToolUse errors to redacted warnings and continues', async () => {
    const registry = registryFrom([
      hook('exit-1', { id: 'fails', event: 'PostToolUse', order: 0 }),
      hook('allow-context', { id: 'ok', event: 'PostToolUse', order: 1 }),
    ]);
    const runner = createHookRunner(registry, deps());
    const result = await runner.runEvent('PostToolUse', preUsePayload());
    expect(result.error).toBeUndefined();
    expect(result.context).toBe('from-fixture');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('fails');
    // Warning must not leak command line or environment.
    expect(result.warnings[0]).not.toContain('exit-1 ');
  });

  it('does not modify the input payload', async () => {
    const registry = createHookRegistry({
      SessionStart: {},
      SessionEnd: {},
      PreToolUse: { audit: { command: 'echo', order: 0 } },
      PostToolUse: {},
    });
    const runner = createHookRunner(registry, deps());
    const payload = preUsePayload({ toolName: 'Bash', input: { command: 'ls' } });
    const snapshot = { ...payload };
    await runner.runEvent('PreToolUse', payload);
    expect(payload).toEqual(snapshot);
  });
});

describe('createHookRegistry ordering', () => {
  it('sorts hooks by order then id deterministically', () => {
    const registry = createHookRegistry({
      SessionStart: {},
      SessionEnd: {},
      PreToolUse: {
        b: { command: 'echo b', order: 1 },
        a: { command: 'echo a', order: 1 },
        z: { command: 'echo z', order: 0 },
      },
      PostToolUse: {},
    });
    const ids = registry.forEvent('PreToolUse').map((h) => h.id);
    expect(ids).toEqual(['z', 'a', 'b']);
    expect(registry.isEmpty()).toBe(false);
  });

  it('reports empty when no hooks are configured', () => {
    const registry = createHookRegistry({
      SessionStart: {},
      SessionEnd: {},
      PreToolUse: {},
      PostToolUse: {},
    });
    expect(registry.isEmpty()).toBe(true);
    expect(registry.forEvent('SessionStart')).toEqual([]);
  });
});
