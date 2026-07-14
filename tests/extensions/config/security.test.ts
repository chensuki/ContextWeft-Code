import { mkdtemp, rm, writeFile, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtensionConfigError } from '../../../src/extensions/errors.js';
import {
  resolveHeaderTemplates,
  resolveProcessEnvTemplates,
} from '../../../src/extensions/config/env-template.js';
import { parseExtensionConfig } from '../../../src/extensions/config/schema.js';
import { loadExtensionConfig, mergeExtensionConfigs } from '../../../src/extensions/config/loader.js';
import type { ExtensionConfigPaths } from '../../../src/extensions/config/types.js';

function rawTemplate(body: string): string {
  return `\${${body}}`;
}

function captureError(action: () => unknown): unknown {
  try {
    action();
    return undefined;
  } catch (error) {
    return error;
  }
}

/**
 * Problem 1: dynamic key/path leakage and log injection.
 * Secret-as-key, CR/LF in keys, unknown top-level keys, illegal MCP/header/env
 * keys, and missing env names must never appear verbatim in error messages.
 */
describe('problem 1 — key/path leakage and log injection', () => {
  it('does not echo a secret used as an unknown top-level field name', () => {
    const secret = 'sk-secret-fixture-key-12345';
    const error = captureError(() =>
      parseExtensionConfig(
        {
          schemaVersion: 1,
          [secret]: 'value',
        },
        'project settings',
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain(secret);
  });

  it('does not echo a CR/LF-laced unknown key that could inject log lines', () => {
    const injectedKey = 'evil\r\nX-Forged: admin';
    const error = captureError(() =>
      parseExtensionConfig(
        {
          schemaVersion: 1,
          [injectedKey]: 'value',
        },
        'project settings',
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    // The injected CR/LF must not survive into the error message.
    expect(String(error)).not.toContain('\r');
    expect(String(error)).not.toContain('X-Forged');
  });

  it('does not echo an illegal MCP server id used as a record key', () => {
    const badKey = 'UPPERCASE_ILLEGAL_ID';
    const error = captureError(() =>
      parseExtensionConfig(
        {
          schemaVersion: 1,
          mcpServers: {
            [badKey]: { enabled: true, transport: 'stdio', command: 'node' },
          },
        },
        'project settings',
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain(badKey);
  });

  it('does not echo an illegal header name from the header record', () => {
    const badHeader = 'Bad Header With Space';
    const error = captureError(() =>
      parseExtensionConfig(
        {
          schemaVersion: 1,
          mcpServers: {
            remote: {
              enabled: true,
              transport: 'streamable-http',
              url: 'https://example.com/mcp',
              headers: { [badHeader]: 'static' },
            },
          },
        },
        'project settings',
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain(badHeader);
  });

  it('does not echo an illegal env variable name from the env record', () => {
    const badEnv = '0-INVALID-ENV';
    const error = captureError(() =>
      parseExtensionConfig(
        {
          schemaVersion: 1,
          mcpServers: {
            local: {
              enabled: true,
              transport: 'stdio',
              command: 'node',
              env: { [badEnv]: 'static' },
            },
          },
        },
        'project settings',
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain(badEnv);
  });

  it('does not echo a missing env variable name in resolver errors', () => {
    const missingName = 'UNRESOLVED_FIXTURE_SECRET';
    const error = captureError(() =>
      resolveProcessEnvTemplates(
        { ORDINARY: rawTemplate(missingName) },
        {} as NodeJS.ProcessEnv,
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain(missingName);
  });

  it('does not echo a missing env name during header resolution', () => {
    const missingName = 'HEADER_FIXTURE_TOKEN';
    const error = captureError(() =>
      resolveHeaderTemplates(
        { Authorization: `Bearer ${rawTemplate(missingName)}` },
        {} as NodeJS.ProcessEnv,
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain(missingName);
  });
});

/**
 * Problem 2: header values expanded from env must be re-validated for CR/LF.
 * Static names/values and expanded values alike must reject line breaks.
 */
describe('problem 2 — CR/LF after header expansion', () => {
  it('rejects an env-expanded header value containing CR/LF', () => {
    const secretValue = 'ok\r\nInjected: yes';
    const error = captureError(() =>
      resolveHeaderTemplates(
        { 'X-Custom': rawTemplate('EXPANDED') },
        { EXPANDED: secretValue } as NodeJS.ProcessEnv,
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain(secretValue);
    expect(String(error)).not.toContain('Injected');
  });

  it('rejects a static header value containing CR/LF at resolve time', () => {
    const error = captureError(() =>
      resolveHeaderTemplates(
        { 'X-Static': 'line1\r\nline2' },
        {} as NodeJS.ProcessEnv,
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain('line1\r\nline2');
  });

  it('rejects an expanded process env value containing CR/LF', () => {
    const secretValue = 'val\r\nPOISON=1';
    const error = captureError(() =>
      resolveProcessEnvTemplates(
        { ORDINARY: rawTemplate('EXPANDED') },
        { EXPANDED: secretValue } as NodeJS.ProcessEnv,
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain(secretValue);
  });
});

/**
 * Problem 3: env own-property and prototype safety.
 * Inherited env properties must not be read; __proto__/constructor/prototype
 * must not silently disappear or pollute prototypes.
 */
describe('problem 3 — env own-property and prototype safety', () => {
  it('does not read an inherited env property', () => {
    // An env object whose prototype carries a value must not satisfy a template.
    const env = Object.create({ INHERITED: 'should-not-be-used' });
    const error = captureError(() =>
      resolveProcessEnvTemplates(
        { ORDINARY: rawTemplate('INHERITED') },
        env as NodeJS.ProcessEnv,
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
  });

  it('rejects __proto__ as an env key without polluting Object.prototype', () => {
    const proto = Object.prototype as Record<string, unknown>;
    const before = proto.polluted;
    captureError(() =>
      parseExtensionConfig(
        {
          schemaVersion: 1,
          mcpServers: {
            local: {
              enabled: true,
              transport: 'stdio',
              command: 'node',
              env: { __proto__: 'static' },
            },
          },
        },
        'project settings',
      ),
    );
    expect(proto.polluted).toBe(before);
  });

  it('rejects constructor as an env key', () => {
    const error = captureError(() =>
      parseExtensionConfig(
        {
          schemaVersion: 1,
          mcpServers: {
            local: {
              enabled: true,
              transport: 'stdio',
              command: 'node',
              env: { constructor: 'static' },
            },
          },
        },
        'project settings',
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
  });

  it('rejects prototype as an env key', () => {
    const error = captureError(() =>
      parseExtensionConfig(
        {
          schemaVersion: 1,
          mcpServers: {
            local: {
              enabled: true,
              transport: 'stdio',
              command: 'node',
              env: { prototype: 'static' },
            },
          },
        },
        'project settings',
      ),
    );
    expect(error).toBeInstanceOf(ExtensionConfigError);
  });
});

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function createPaths(): Promise<ExtensionConfigPaths> {
  const root = await mkdtemp(join(tmpdir(), 'contextweft-sec-'));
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

/** Non-blocking but recommended locks per handoff §4.4. */
describe('non-blocking locks', () => {
  it('replaces a whole hook entry on project override, not field-level merge', () => {
    const user = parseExtensionConfig(
      {
        schemaVersion: 1,
        hooks: {
          SessionStart: { audit: { command: 'user-audit', order: 1 } },
          SessionEnd: {},
          PreToolUse: {},
          PostToolUse: {},
        },
      },
      'user',
    );
    const project = parseExtensionConfig(
      {
        schemaVersion: 1,
        hooks: {
          SessionStart: { audit: { command: 'project-audit' } },
          SessionEnd: {},
          PreToolUse: {},
          PostToolUse: {},
        },
      },
      'project',
    );
    const merged = mergeExtensionConfigs(user, project);
    const audit = merged.hooks.SessionStart.audit;
    // Whole-entry replacement: project's audit replaces user's; order is gone.
    expect(audit).toMatchObject({ command: 'project-audit' });
    expect(audit?.order).toBeUndefined();
  });

  it('rejects a settings file exceeding 1 MiB', async () => {
    const paths = await createPaths();
    const oversized = { schemaVersion: 1, padding: 'x'.repeat(1024 * 1024 + 10) };
    await writeJson(paths.projectSettings, oversized);
    await expect(loadExtensionConfig({ paths })).rejects.toBeInstanceOf(ExtensionConfigError);
  });

  it('does not create any directories when loading settings', async () => {
    const paths = await createPaths();
    // Do not write any files; loader must not create the parent dirs.
    await expect(loadExtensionConfig({ paths })).resolves.toBeDefined();
    const userDir = join(paths.userSettings, '..');
    await expect(stat(userDir)).rejects.toThrow();
  });

  it('allows link-local and private HTTPS addresses per Spec (no SSRF blocklist)', () => {
    for (const url of ['https://169.254.169.254/mcp', 'https://10.0.0.1/mcp', 'https://192.168.1.1/mcp']) {
      expect(
        parseExtensionConfig(
          {
            schemaVersion: 1,
            mcpServers: { demo: { enabled: true, transport: 'streamable-http', url } },
          },
          'project settings',
        ).mcpServers.demo,
      ).toMatchObject({ url });
    }
  });

  it('treats $${VAR} as a literal $ followed by a template, not an escaped sequence', () => {
    // $$ is not an escape; the ${VAR} after it still expands.
    const result = resolveProcessEnvTemplates(
      { ORDINARY: `$$${rawTemplate('VAR')}` },
      { VAR: 'value' } as NodeJS.ProcessEnv,
    );
    expect(result.ORDINARY).toBe('$$value');
  });
});
