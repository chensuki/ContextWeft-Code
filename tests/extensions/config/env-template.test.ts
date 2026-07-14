import { describe, expect, it } from 'vitest';
import { ExtensionConfigError } from '../../../src/extensions/errors.js';
import {
  expandEnvTemplate,
  resolveHeaderTemplates,
  resolveProcessEnvTemplates,
} from '../../../src/extensions/config/env-template.js';
import { parseExtensionConfig } from '../../../src/extensions/config/schema.js';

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

describe('expandEnvTemplate', () => {
  it('expands one or more uppercase snake-case variables inside ordinary text', () => {
    expect(
      expandEnvTemplate(`Bearer ${rawTemplate('ACCESS_TOKEN')}:${rawTemplate('ACCOUNT_2')}`, {
        ACCESS_TOKEN: 'token-value',
        ACCOUNT_2: 'account-value',
      }),
    ).toBe('Bearer token-value:account-value');
    expect(expandEnvTemplate('static value', {})).toBe('static value');
  });

  it.each([
    [rawTemplate('MISSING'), {}],
    [rawTemplate('EMPTY'), { EMPTY: '' }],
    [rawTemplate('EMPTY'), { EMPTY: '   ' }],
  ])('rejects missing or empty environment values', (template, env) => {
    expect(() => expandEnvTemplate(template, env)).toThrow(ExtensionConfigError);
  });

  it.each([
    rawTemplate('lower_case'),
    rawTemplate('VAR:-fallback'),
    rawTemplate(rawTemplate('VAR')),
    rawTemplate('_LEADING'),
    `prefix ${rawTemplate('BAD.VALUE')}`,
    '$(command)',
    '`command`',
  ])('rejects unsupported or executable template syntax: %s', (value) => {
    expect(() => expandEnvTemplate(value, { VAR: 'value' })).toThrow(ExtensionConfigError);
  });

  it('never includes a plaintext or expanded secret in an error', () => {
    const expandedSecret = 'expanded-fixture-credential';
    const error = captureError(() =>
      expandEnvTemplate(`${rawTemplate('FIRST')}-$(plaintext-fixture-secret)`, {
        FIRST: expandedSecret,
      }),
    );

    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).not.toContain('plaintext-fixture-secret');
    expect(String(error)).not.toContain(expandedSecret);
  });
});

describe('sensitive template validation', () => {
  it.each([
    'Authorization',
    'Proxy-Authorization',
    'X-API-Key',
    'X-Service-Token',
    'X-Client-Secret',
    'X-Database-Password',
    'X-Custom-Api-Key-Value',
  ])('requires a legal env template in sensitive header %s', (headerName) => {
    const input = {
      schemaVersion: 1,
      mcpServers: {
        remote: {
          enabled: true,
          transport: 'streamable-http',
          url: 'https://example.com/mcp',
          headers: { [headerName]: 'plaintext-fixture-secret' },
        },
      },
    };
    const error = captureError(() => parseExtensionConfig(input, 'project settings'));

    expect(error).toBeInstanceOf(ExtensionConfigError);
    expect(String(error)).toContain('mcpServers.remote.headers');
    expect(String(error)).not.toContain('plaintext-fixture-secret');
  });

  it('allows templated sensitive headers and static non-sensitive headers', () => {
    const config = parseExtensionConfig(
      {
        schemaVersion: 1,
        mcpServers: {
          remote: {
            enabled: true,
            transport: 'streamable-http',
            url: 'https://example.com/mcp',
            headers: {
              Authorization: `Bearer ${rawTemplate('ACCESS_TOKEN')}`,
              'X-Request-Mode': 'static',
            },
          },
        },
      },
      'project settings',
    );

    expect(config.mcpServers.remote).toMatchObject({
      headers: {
        Authorization: `Bearer ${rawTemplate('ACCESS_TOKEN')}`,
        'X-Request-Mode': 'static',
      },
    });
  });

  it.each([
    'SERVICE_API_KEY',
    'ACCESS_TOKEN',
    'CLIENT_SECRET',
    'DATABASE_PASSWORD',
  ])('requires sensitive process env %s to equal one template exactly', (key) => {
    for (const value of [
      'plaintext-fixture-secret',
      `Bearer ${rawTemplate('SOURCE_SECRET')}`,
      `${rawTemplate('SOURCE_SECRET')}:x`,
    ]) {
      const error = captureError(() =>
        parseExtensionConfig(
          {
            schemaVersion: 1,
            mcpServers: {
              local: {
                enabled: true,
                transport: 'stdio',
                command: 'node',
                env: { [key]: value },
              },
            },
          },
          'project settings',
        ),
      );

      expect(error).toBeInstanceOf(ExtensionConfigError);
      expect(String(error)).not.toContain('plaintext-fixture-secret');
      expect(String(error)).not.toContain('Bearer');
    }
  });

  it('allows exact templates for sensitive process env and mixed templates for ordinary env', () => {
    const config = parseExtensionConfig(
      {
        schemaVersion: 1,
        mcpServers: {
          local: {
            enabled: true,
            transport: 'stdio',
            command: 'node',
            env: {
              ACCESS_TOKEN: rawTemplate('SOURCE_TOKEN'),
              SERVICE_URL: `https://${rawTemplate('SERVICE_HOST')}/mcp`,
              TOKENIZER_MODE: 'static',
            },
          },
        },
      },
      'project settings',
    );

    expect(config.mcpServers.local).toMatchObject({
      env: {
        ACCESS_TOKEN: rawTemplate('SOURCE_TOKEN'),
        SERVICE_URL: `https://${rawTemplate('SERVICE_HOST')}/mcp`,
        TOKENIZER_MODE: 'static',
      },
    });
  });
});

describe('template resolvers', () => {
  it('resolves headers into a new object without mutating the input', () => {
    const headers = Object.freeze({
      Authorization: `Bearer ${rawTemplate('ACCESS_TOKEN')}`,
      'X-Static': 'static',
    });
    const snapshot = { ...headers };

    const resolved = resolveHeaderTemplates(headers, { ACCESS_TOKEN: 'expanded-token' });

    expect(resolved).toEqual({ Authorization: 'Bearer expanded-token', 'X-Static': 'static' });
    expect(resolved).not.toBe(headers);
    expect(headers).toEqual(snapshot);
  });

  it('resolves process env into a new object without mutating the input', () => {
    const values = Object.freeze({
      ACCESS_TOKEN: rawTemplate('SOURCE_TOKEN'),
      MODE: `prefix-${rawTemplate('MODE')}`,
    });
    const snapshot = { ...values };

    const resolved = resolveProcessEnvTemplates(values, {
      SOURCE_TOKEN: 'expanded-token',
      MODE: 'test',
    });

    expect(resolved).toEqual({ ACCESS_TOKEN: 'expanded-token', MODE: 'prefix-test' });
    expect(resolved).not.toBe(values);
    expect(values).toEqual(snapshot);
  });

  it('does not leak prior expansions or complete inputs when a later template fails', () => {
    const expandedSecret = 'expanded-fixture-credential';
    const headers = {
      Authorization: `Bearer ${rawTemplate('PRESENT_TOKEN')}`,
      'X-Service-Secret': rawTemplate('MISSING_SECRET'),
    };
    const processValues = {
      ACCESS_TOKEN: rawTemplate('PRESENT_TOKEN'),
      CLIENT_SECRET: rawTemplate('MISSING_SECRET'),
    };

    for (const action of [
      () => resolveHeaderTemplates(headers, { PRESENT_TOKEN: expandedSecret }),
      () => resolveProcessEnvTemplates(processValues, { PRESENT_TOKEN: expandedSecret }),
    ]) {
      const error = captureError(action);
      expect(error).toBeInstanceOf(ExtensionConfigError);
      expect(String(error)).not.toContain(expandedSecret);
      expect(String(error)).not.toContain(JSON.stringify(headers));
      expect(String(error)).not.toContain(JSON.stringify(processValues));
    }
  });
});
