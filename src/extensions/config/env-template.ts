import { ExtensionConfigError } from '../errors.js';

const ENV_TEMPLATE_PATTERN = /\$\{([A-Z][A-Z0-9_]*)\}/gu;
const EXACT_ENV_TEMPLATE_PATTERN = /^\$\{[A-Z][A-Z0-9_]*\}$/u;
const SENSITIVE_ENV_KEY_PATTERN = /(API_KEY|TOKEN|SECRET|PASSWORD)$/iu;
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sensitiveHeaderName(name: string): boolean {
  const normalized = name.toLowerCase();
  return (
    normalized === 'authorization' ||
    normalized === 'proxy-authorization' ||
    normalized === 'x-api-key' ||
    /token|secret|password|api-key/iu.test(name)
  );
}

function templateError(source: string, path: string, reason: string): ExtensionConfigError {
  return new ExtensionConfigError({ source, path, reason });
}

function validateSyntax(value: string, source: string, path: string): void {
  if (/\$\(|`/u.test(value)) {
    throw templateError(source, path, 'contains unsupported template syntax');
  }
}

/** Reads an env value only from own properties, never inherited ones. */
function readOwnEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (PROTOTYPE_KEYS.has(name)) return undefined;
  return Object.hasOwn(env, name) ? env[name] : undefined;
}

function expand(value: string, env: NodeJS.ProcessEnv, source: string, path: string): string {
  validateSyntax(value, source, path);
  const expanded = value.replace(ENV_TEMPLATE_PATTERN, (_template, name: string) => {
    const replacement = readOwnEnv(env, name);
    if (!replacement?.trim()) {
      throw templateError(source, path, 'requires a non-empty environment variable');
    }
    return replacement;
  });
  if (expanded.includes('${')) {
    throw templateError(source, path, 'contains unsupported template syntax');
  }
  return expanded;
}

/** Expands only uppercase snake-case environment templates in a string. */
export function expandEnvTemplate(value: string, env: NodeJS.ProcessEnv): string {
  try {
    return expand(value, env, 'environment template', '$');
  } catch (error) {
    if (error instanceof ExtensionConfigError) throw error;
    throw templateError('environment template', '$', 'could not be expanded');
  }
}

function assertHeaderPolicy(name: string, value: string): void {
  const containsTemplate = /\$\{[A-Z][A-Z0-9_]*\}/u.test(value);
  if (sensitiveHeaderName(name) && !containsTemplate) {
    throw templateError('HTTP headers', name, 'requires an environment template');
  }
}

function rejectLineBreaks(value: string, source: string, path: string): void {
  if (/[\r\n]/u.test(value)) {
    throw templateError(source, path, 'must not contain CR or LF after expansion');
  }
}

/** Resolves HTTP header templates into a new immutable object. */
export function resolveHeaderTemplates(
  headers: Readonly<Record<string, string>>,
  env: NodeJS.ProcessEnv,
): Readonly<Record<string, string>> {
  try {
    const resolved: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (PROTOTYPE_KEYS.has(name)) {
        throw templateError('HTTP headers', 'headers', 'must not use a prototype meta key');
      }
      rejectLineBreaks(name, 'HTTP headers', name);
      assertHeaderPolicy(name, value);
      const expanded = expand(value, env, 'HTTP headers', name);
      rejectLineBreaks(expanded, 'HTTP headers', name);
      resolved[name] = expanded;
    }
    return Object.freeze(resolved);
  } catch (error) {
    if (error instanceof ExtensionConfigError) throw error;
    throw templateError('HTTP headers', '$', 'could not be resolved');
  }
}

function assertProcessEnvPolicy(name: string, value: string): void {
  if (SENSITIVE_ENV_KEY_PATTERN.test(name) && !EXACT_ENV_TEMPLATE_PATTERN.test(value)) {
    throw templateError('process environment', name, 'requires exactly one environment template');
  }
}

/** Resolves configured child-process environment templates into a new immutable object. */
export function resolveProcessEnvTemplates(
  values: Readonly<Record<string, string>>,
  env: NodeJS.ProcessEnv,
): Readonly<Record<string, string>> {
  try {
    const resolved: Record<string, string> = {};
    for (const [name, value] of Object.entries(values)) {
      if (PROTOTYPE_KEYS.has(name)) {
        throw templateError('process environment', 'env', 'must not use a prototype meta key');
      }
      assertProcessEnvPolicy(name, value);
      const expanded = expand(value, env, 'process environment', name);
      rejectLineBreaks(expanded, 'process environment', name);
      resolved[name] = expanded;
    }
    return Object.freeze(resolved);
  } catch (error) {
    if (error instanceof ExtensionConfigError) throw error;
    throw templateError('process environment', '$', 'could not be resolved');
  }
}
