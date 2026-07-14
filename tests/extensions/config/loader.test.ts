import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtensionConfigError } from '../../../src/extensions/errors.js';
import {
  loadExtensionConfig,
  mergeExtensionConfigs,
  parseExtensionConfig,
} from '../../../src/extensions/config/loader.js';
import type { ExtensionConfigPaths } from '../../../src/extensions/config/types.js';

const temporaryDirectories: string[] = [];

function rawTemplate(body: string): string {
  return `\${${body}}`;
}

async function createPaths(): Promise<ExtensionConfigPaths> {
  const root = await mkdtemp(join(tmpdir(), 'contextweft-config-'));
  temporaryDirectories.push(root);
  return {
    userSettings: join(root, 'user', 'settings.json'),
    projectSettings: join(root, 'project', 'settings.json'),
    userCommands: join(root, 'user', 'commands'),
    projectCommands: join(root, 'project', 'commands'),
    userSkills: join(root, 'user', 'skills'),
    projectSkills: join(root, 'project', 'skills'),
  };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(value), 'utf8');
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

describe('mergeExtensionConfigs', () => {
  it('replaces an MCP server as a whole and preserves stable entry order', () => {
    const user = parseExtensionConfig(
      {
        schemaVersion: 1,
        mcpServers: {
          demo: {
            enabled: true,
            transport: 'stdio',
            command: 'node',
            denyTools: ['delete'],
          },
          retained: { enabled: false, transport: 'stdio', command: 'node' },
        },
      },
      'user settings',
    );
    const project = parseExtensionConfig(
      {
        schemaVersion: 1,
        mcpServers: {
          demo: {
            enabled: true,
            transport: 'streamable-http',
            url: 'https://example.com/mcp',
          },
          added: { enabled: false, transport: 'stdio', command: 'node' },
        },
      },
      'project settings',
    );

    const merged = mergeExtensionConfigs(user, project);

    expect(Object.keys(merged.mcpServers)).toEqual(['demo', 'retained', 'added']);
    expect(merged.mcpServers.demo).toEqual({
      enabled: true,
      transport: 'streamable-http',
      url: 'https://example.com/mcp',
    });
    expect(merged.mcpServers.demo).not.toHaveProperty('denyTools');
  });

  it('replaces hooks by event and hook ID without deep merging', () => {
    const user = parseExtensionConfig(
      {
        schemaVersion: 1,
        hooks: {
          PreToolUse: {
            audit: { command: 'user-audit', order: 10, timeoutMs: 2000 },
            retained: { command: 'retained' },
          },
        },
      },
      'user settings',
    );
    const project = parseExtensionConfig(
      {
        schemaVersion: 1,
        hooks: {
          PreToolUse: {
            audit: { command: 'project-audit' },
            added: { command: 'added' },
          },
        },
      },
      'project settings',
    );

    const merged = mergeExtensionConfigs(user, project);

    expect(Object.keys(merged.hooks.PreToolUse)).toEqual(['audit', 'retained', 'added']);
    expect(merged.hooks.PreToolUse.audit).toEqual({ command: 'project-audit' });
  });

  it('uses only the project allowCommandOverrides authorization', () => {
    const user = parseExtensionConfig(
      { schemaVersion: 1, allowCommandOverrides: ['help'] },
      'user settings',
    );
    const emptyProject = parseExtensionConfig({ schemaVersion: 1 }, 'project settings');
    const authorizedProject = parseExtensionConfig(
      { schemaVersion: 1, allowCommandOverrides: ['review'] },
      'project settings',
    );

    expect(mergeExtensionConfigs(user, emptyProject).allowCommandOverrides).toEqual([]);
    expect(mergeExtensionConfigs(user, authorizedProject).allowCommandOverrides).toEqual([
      'review',
    ]);
  });

  it('does not mutate inputs and returns a deeply immutable config', () => {
    const user = parseExtensionConfig(
      {
        schemaVersion: 1,
        mcpServers: { local: { enabled: true, transport: 'stdio', command: 'node' } },
      },
      'user settings',
    );
    const project = parseExtensionConfig({ schemaVersion: 1 }, 'project settings');
    const userSnapshot = structuredClone(user);

    const merged = mergeExtensionConfigs(user, project);

    expect(user).toEqual(userSnapshot);
    expect(merged).not.toBe(user);
    expect(Object.isFrozen(merged)).toBe(true);
    expect(Object.isFrozen(merged.mcpServers)).toBe(true);
    expect(Object.isFrozen(merged.mcpServers.local)).toBe(true);
  });
});

describe('parseExtensionConfig', () => {
  it('accepts schema version 1 and supplies immutable empty collections', () => {
    const config = parseExtensionConfig({ schemaVersion: 1 }, 'project settings');

    expect(config).toEqual({
      schemaVersion: 1,
      allowCommandOverrides: [],
      mcpServers: {},
      hooks: { SessionStart: {}, SessionEnd: {}, PreToolUse: {}, PostToolUse: {} },
    });
    expect(Object.isFrozen(config.hooks.SessionStart)).toBe(true);
  });

  it.each([
    [{ schemaVersion: 2 }, 'schemaVersion'],
    [{ schemaVersion: 1, extra: true }, 'extra'],
    [
      {
        schemaVersion: 1,
        mcpServers: {
          demo: { enabled: true, transport: 'stdio', command: 'node', extra: true },
        },
      },
      'mcpServers.demo',
    ],
    [
      {
        schemaVersion: 1,
        hooks: { PreToolUse: { audit: { command: 'audit', extra: true } } },
      },
      'hooks.PreToolUse.audit',
    ],
  ])('rejects invalid versions and unknown fields with a safe path', (input, path) => {
    expect(() => parseExtensionConfig(input, 'project settings')).toThrow(ExtensionConfigError);
    expect(() => parseExtensionConfig(input, 'project settings')).toThrow(/project settings/);
    expect(() => parseExtensionConfig(input, 'project settings')).toThrow(new RegExp(path));
  });

  it.each([
    { schemaVersion: 1, allowCommandOverrides: ['Upper'] },
    {
      schemaVersion: 1,
      mcpServers: { Upper: { enabled: true, transport: 'stdio', command: 'node' } },
    },
    {
      schemaVersion: 1,
      hooks: { PreToolUse: { Upper: { command: 'audit' } } },
    },
  ])('rejects IDs outside the common lowercase identifier grammar', (input) => {
    expect(() => parseExtensionConfig(input, 'project settings')).toThrow(/project settings/);
  });

  it('validates server, hook, header, and process env fields strictly', () => {
    const invalidValues = [
      {
        schemaVersion: 1,
        mcpServers: { demo: { enabled: true, transport: 'stdio', command: '' } },
      },
      {
        schemaVersion: 1,
        mcpServers: {
          demo: { enabled: true, transport: 'stdio', command: 'node', connectTimeoutMs: 120001 },
        },
      },
      {
        schemaVersion: 1,
        mcpServers: {
          demo: { enabled: true, transport: 'stdio', command: 'node', env: { 'BAD-KEY': 'x' } },
        },
      },
      {
        schemaVersion: 1,
        mcpServers: {
          demo: {
            enabled: true,
            transport: 'streamable-http',
            url: 'https://example.com',
            headers: { 'X-Test': 'bad\r\nvalue' },
          },
        },
      },
      {
        schemaVersion: 1,
        hooks: { PreToolUse: { audit: { command: 'audit', timeoutMs: 0 } } },
      },
    ];

    for (const value of invalidValues) {
      expect(() => parseExtensionConfig(value, 'security fixture')).toThrow(ExtensionConfigError);
    }
  });

  it.each([
    'https://example.com/mcp',
    'http://localhost:3000/mcp',
    'http://127.42.1.2/mcp',
    'http://[::1]:3000/mcp',
  ])('accepts a secure Streamable HTTP URL: %s', (url) => {
    expect(
      parseExtensionConfig(
        {
          schemaVersion: 1,
          mcpServers: { demo: { enabled: true, transport: 'streamable-http', url } },
        },
        'project settings',
      ).mcpServers.demo,
    ).toMatchObject({ url });
  });

  it.each([
    'http://example.com/mcp',
    'http://10.0.0.1/mcp',
    'ftp://localhost/mcp',
    'https://user:password@example.com/mcp',
  ])('rejects unsafe Streamable HTTP URL without leaking credentials: %s', (url) => {
    let thrown: unknown;
    try {
      parseExtensionConfig(
        {
          schemaVersion: 1,
          mcpServers: { demo: { enabled: true, transport: 'streamable-http', url } },
        },
        'project settings',
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ExtensionConfigError);
    expect(String(thrown)).toContain('mcpServers.demo.url');
    expect(String(thrown)).not.toContain(url);
    expect(String(thrown)).not.toContain('password');
  });
});

describe('loadExtensionConfig', () => {
  it('treats missing settings as empty and returns all injected extension paths', async () => {
    const paths = await createPaths();

    const resolved = await loadExtensionConfig({ paths });

    expect(resolved.paths).toEqual(paths);
    expect(resolved.config).toEqual({
      schemaVersion: 1,
      allowCommandOverrides: [],
      mcpServers: {},
      hooks: { SessionStart: {}, SessionEnd: {}, PreToolUse: {}, PostToolUse: {} },
    });
  });

  it('loads, parses, and merges both settings files without expanding secrets', async () => {
    const paths = await createPaths();
    await writeJson(paths.userSettings, {
      schemaVersion: 1,
      mcpServers: {
        demo: { enabled: true, transport: 'stdio', command: 'node' },
      },
    });
    await writeJson(paths.projectSettings, {
      schemaVersion: 1,
      mcpServers: {
        remote: {
          enabled: true,
          transport: 'streamable-http',
          url: 'https://example.com/mcp',
          headers: { Authorization: `Bearer ${rawTemplate('MCP_TOKEN')}` },
        },
      },
    });

    const resolved = await loadExtensionConfig({ paths });

    expect(resolved.config.mcpServers.remote).toMatchObject({
      headers: { Authorization: `Bearer ${rawTemplate('MCP_TOKEN')}` },
    });
    expect(JSON.stringify(resolved)).not.toContain('expanded-secret');
  });

  it.each([
    'invalid JSON',
    '{"schemaVersion":1,"secret":"plaintext-fixture-secret"}',
  ])('maps invalid JSON and schema errors to redacted domain errors', async (contents) => {
    const paths = await createPaths();
    await mkdir(join(paths.projectSettings, '..'), { recursive: true });
    await writeFile(paths.projectSettings, contents, 'utf8');

    let thrown: unknown;
    try {
      await loadExtensionConfig({ paths });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ExtensionConfigError);
    expect(String(thrown)).toContain(paths.projectSettings);
    expect(String(thrown)).not.toContain(contents);
    expect(String(thrown)).not.toContain('plaintext-fixture-secret');
  });

  it('maps non-UTF-8 data and read failures to redacted domain errors', async () => {
    const nonUtf8Paths = await createPaths();
    await mkdir(join(nonUtf8Paths.userSettings, '..'), { recursive: true });
    await writeFile(nonUtf8Paths.userSettings, Uint8Array.from([0xff, 0xfe, 0xfd]));
    await expect(loadExtensionConfig({ paths: nonUtf8Paths })).rejects.toThrow(
      ExtensionConfigError,
    );

    const unreadablePaths = await createPaths();
    await mkdir(unreadablePaths.projectSettings, { recursive: true });
    await expect(loadExtensionConfig({ paths: unreadablePaths })).rejects.toThrow(
      ExtensionConfigError,
    );
  });
});
