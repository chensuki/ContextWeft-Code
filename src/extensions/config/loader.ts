import { readFile, stat } from 'node:fs/promises';
import { ExtensionConfigError } from '../errors.js';
import { parseExtensionConfig } from './schema.js';
import type {
  ExtensionConfig,
  ExtensionConfigLoadInput,
  ExtensionConfigPaths,
  HookConfig,
  ResolvedExtensionConfig,
} from './types.js';

const MAX_CONFIG_BYTES = 1024 * 1024;
const EMPTY_CONFIG_VALUE = { schemaVersion: 1 } as const;

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 'ENOENT'
  );
}

async function readSettingsFile(path: string): Promise<unknown | undefined> {
  try {
    const fileStats = await stat(path);
    if (!fileStats.isFile()) throw new Error('not a file');
    if (fileStats.size > MAX_CONFIG_BYTES) {
      throw new ExtensionConfigError({ source: path, path: '$', reason: 'file exceeds 1 MiB' });
    }
    const contents = await readFile(path);
    if (contents.byteLength > MAX_CONFIG_BYTES) {
      throw new ExtensionConfigError({ source: path, path: '$', reason: 'file exceeds 1 MiB' });
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contents));
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    if (error instanceof ExtensionConfigError) throw error;
    throw new ExtensionConfigError({ source: path, path: '$', reason: 'cannot read valid JSON' });
  }
}

function cloneAndFreeze<T>(value: T): T {
  const clone = structuredClone(value);
  if (typeof clone !== 'object' || clone === null) return clone;
  for (const nested of Object.values(clone)) cloneAndFreezeInPlace(nested);
  return Object.freeze(clone);
}

function cloneAndFreezeInPlace(value: unknown): void {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return;
  for (const nested of Object.values(value)) cloneAndFreezeInPlace(nested);
  Object.freeze(value);
}

function mergeHookRecords(
  user: Readonly<Record<string, HookConfig>>,
  project: Readonly<Record<string, HookConfig>>,
): Readonly<Record<string, HookConfig>> {
  return { ...user, ...project };
}

/** Merges user and project config using project authorization and whole-entry replacement. */
export function mergeExtensionConfigs(
  user: ExtensionConfig,
  project: ExtensionConfig,
): ExtensionConfig {
  return cloneAndFreeze({
    schemaVersion: 1 as const,
    allowCommandOverrides: [...project.allowCommandOverrides],
    mcpServers: { ...user.mcpServers, ...project.mcpServers },
    hooks: {
      SessionStart: mergeHookRecords(user.hooks.SessionStart, project.hooks.SessionStart),
      SessionEnd: mergeHookRecords(user.hooks.SessionEnd, project.hooks.SessionEnd),
      PreToolUse: mergeHookRecords(user.hooks.PreToolUse, project.hooks.PreToolUse),
      PostToolUse: mergeHookRecords(user.hooks.PostToolUse, project.hooks.PostToolUse),
    },
  });
}

function immutablePaths(paths: ExtensionConfigPaths): ExtensionConfigPaths {
  return Object.freeze({ ...paths });
}

/** Reads and merges explicitly injected user and project extension settings without side effects. */
export async function loadExtensionConfig(
  input: ExtensionConfigLoadInput,
): Promise<ResolvedExtensionConfig> {
  try {
    const [userValue, projectValue] = await Promise.all([
      readSettingsFile(input.paths.userSettings),
      readSettingsFile(input.paths.projectSettings),
    ]);
    const user = parseExtensionConfig(userValue ?? EMPTY_CONFIG_VALUE, input.paths.userSettings);
    const project = parseExtensionConfig(
      projectValue ?? EMPTY_CONFIG_VALUE,
      input.paths.projectSettings,
    );
    return Object.freeze({
      config: mergeExtensionConfigs(user, project),
      paths: immutablePaths(input.paths),
    });
  } catch (error) {
    if (error instanceof ExtensionConfigError) throw error;
    throw new ExtensionConfigError({
      source: 'extension settings',
      path: '$',
      reason: 'load failed',
    });
  }
}

export { parseExtensionConfig } from './schema.js';
export type {
  ExtensionConfigLoadInput,
  ExtensionConfigPaths,
  ResolvedExtensionConfig,
} from './types.js';
