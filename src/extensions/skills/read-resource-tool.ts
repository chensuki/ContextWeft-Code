import { lstat, readFile, realpath } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createZodValidator } from '../../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../../core/tool-registry/types.js';
import type { ToolResult } from '../../core/types.js';
import { TOOL_RESULT_SCHEMA } from '../../tools/_utils.js';
import type { SessionExtensionController } from './session-state.js';
import type { SkillRegistryView } from './types.js';

/** Maximum bytes returned from a single resource read (SPEC §9.4). */
const MAX_RESOURCE_BYTES = 50 * 1024;

const RESOURCES_DIR = 'resources';

const INPUT_SCHEMA = z.object({
  skill: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u, 'skill must match the identifier grammar'),
  path: z.string().min(1).max(1024),
});

type ReadResourceInput = z.infer<typeof INPUT_SCHEMA>;

export interface ReadSkillResourceToolDeps {
  readonly registry: SkillRegistryView;
  readonly session: SessionExtensionController;
}

function failure(content: string, recoverable: boolean): ToolResult {
  return { content, is_error: true, is_recoverable: recoverable };
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 'ENOENT'
  );
}

type ResolveResult =
  | { readonly ok: true; readonly resolved: string }
  | { readonly ok: false; readonly message: string };

/**
 * Validates and resolves a resource path inside a skill's `resources/` folder.
 *
 * Security (SPEC §9.4): the path must be relative, must not escape the
 * `resources/` directory after normalization, and the resolved real path must
 * still live under `resources/` (this catches symlinks pointing outside).
 * Returns the absolute resolved path or an error message.
 */
function resolveResourcePath(skillRoot: string, relativePath: string): ResolveResult {
  if (path.isAbsolute(relativePath)) {
    return { ok: false, message: 'path must be a relative path under resources/' };
  }
  const resourcesRoot = path.join(skillRoot, RESOURCES_DIR);
  // normalize() collapses `..` segments lexically; joining a relative path
  // under resourcesRoot then normalizing lets us detect traversal escapes
  // before touching the filesystem.
  const normalized = path.normalize(path.join(resourcesRoot, relativePath));
  if (normalized !== resourcesRoot && !normalized.startsWith(`${resourcesRoot}${path.sep}`)) {
    return { ok: false, message: 'path must not escape the resources/ directory' };
  }
  return { ok: true, resolved: normalized };
}

/** Decodes bytes as strict UTF-8 and rejects NUL / invalid sequences. */
function decodeResource(raw: Buffer): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string } {
  if (raw.includes(0)) {
    return { ok: false, message: 'resource contains NUL bytes; only UTF-8 text is supported' };
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(raw) };
  } catch {
    return { ok: false, message: 'resource is not valid UTF-8 text' };
  }
}

/** Truncates to {@link MAX_RESOURCE_BYTES} bytes without splitting multi-byte chars. */
function truncateResource(text: string): { readonly content: string; readonly truncated: boolean } {
  const encoded = Buffer.byteLength(text, 'utf8');
  if (encoded <= MAX_RESOURCE_BYTES) return { content: text, truncated: false };
  // Slice by characters to avoid splitting a multi-byte sequence, then trim
  // until we are safely under the byte budget.
  let slice = text.slice(0, MAX_RESOURCE_BYTES);
  while (Buffer.byteLength(slice, 'utf8') > MAX_RESOURCE_BYTES) {
    slice = slice.slice(0, slice.length - 1);
  }
  const omitted = encoded - Buffer.byteLength(slice, 'utf8');
  return {
    content: `${slice}\n...[truncated ${omitted} bytes; resource exceeded ${MAX_RESOURCE_BYTES} bytes]...`,
    truncated: true,
  };
}

/** Confirms the resolved path's real location stays under `resources/` (SPEC §9.4). */
async function enforceSymlinkBoundary(
  resolvedPath: string,
  skillRoot: string,
  relativePath: string,
): Promise<ResolveResult> {
  let realFile: string;
  let realResourcesRoot: string;
  try {
    realFile = await realpath(resolvedPath);
    realResourcesRoot = await realpath(path.join(skillRoot, RESOURCES_DIR));
  } catch (error) {
    if (isNotFoundError(error)) {
      return { ok: false, message: `Resource not found: ${relativePath}` };
    }
    return { ok: false, message: 'Cannot resolve resource path' };
  }
  if (
    realFile !== realResourcesRoot &&
    !realFile.startsWith(`${realResourcesRoot}${path.sep}`)
  ) {
    return { ok: false, message: 'path must not escape the resources/ directory' };
  }
  return { ok: true, resolved: resolvedPath };
}

/** Confirms the target is a regular file before reading (SPEC §9.4). */
async function assertRegularFile(
  resolvedPath: string,
  relativePath: string,
): Promise<ResolveResult> {
  let stats: Stats;
  try {
    stats = await lstat(resolvedPath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return { ok: false, message: `Resource not found: ${relativePath}` };
    }
    return { ok: false, message: 'Cannot read resource metadata' };
  }
  if (!stats.isFile()) {
    return { ok: false, message: `Resource is not a regular file: ${relativePath}` };
  }
  return { ok: true, resolved: resolvedPath };
}

/** Reads, decodes and truncates a resource file in one bounded step. */
async function readResourceFile(resolvedPath: string, relativePath: string): Promise<ToolResult> {
  let raw: Buffer;
  try {
    raw = await readFile(resolvedPath);
  } catch (error) {
    if (isNotFoundError(error)) return failure(`Resource not found: ${relativePath}`, false);
    return failure('Cannot read resource file', false);
  }
  const decoded = decodeResource(raw);
  if (!decoded.ok) return failure(decoded.message, false);
  const { content } = truncateResource(decoded.text);
  return { content, is_error: false, is_recoverable: false };
}

/**
 * Resolves and validates a resource through the full security pipeline.
 *
 * Runs: lexical path resolution -> symlink escape check -> regular-file check.
 * Each stage either returns the validated path or a redacted failure message.
 */
async function resolveSafeResource(
  skillRoot: string,
  relativePath: string,
): Promise<ResolveResult> {
  const resolved = resolveResourcePath(skillRoot, relativePath);
  if (!resolved.ok) return resolved;
  const boundary = await enforceSymlinkBoundary(resolved.resolved, skillRoot, relativePath);
  if (!boundary.ok) return boundary;
  return assertRegularFile(boundary.resolved, relativePath);
}

/**
 * Reads one resource from an active skill (SPEC §9.4).
 *
 * Delegates the security pipeline to {@link resolveSafeResource} so this
 * function only wires the activate check to the bounded file reader.
 */
async function runReadResource(
  input: ReadResourceInput,
  deps: ReadSkillResourceToolDeps,
): Promise<ToolResult> {
  const active = deps.session.snapshot().activeSkillNames;
  if (!active.includes(input.skill)) {
    return failure(
      `Skill "${input.skill}" is not active; activate it with UseSkill or /skill use before reading resources.`,
      false,
    );
  }
  const skill = deps.registry.get(input.skill);
  if (!skill) {
    // Active but not in the current generation (e.g. removed by reload).
    return failure(`Skill "${input.skill}" is no longer available.`, false);
  }
  const safe = await resolveSafeResource(skill.root, input.path);
  if (!safe.ok) return failure(safe.message, false);
  return readResourceFile(safe.resolved, input.path);
}

/**
 * Creates the built-in {@link Tool} that reads a resource from an active skill
 * (SPEC §9.4).
 *
 * Only resources of *active* skills can be read, and every read is confined to
 * `<skill-root>/resources/` with symlink/escape rejection. The
 * {@link SessionExtensionController} is captured in the factory closure, mirroring
 * {@link createUseSkillTool}, so the generic {@link ToolContext} stays skill-agnostic.
 */
export function createReadSkillResourceTool(deps: ReadSkillResourceToolDeps): Tool {
  return {
    spec: {
      name: 'ReadSkillResource',
      description:
        'Reads a UTF-8 text resource from an active skill. The path must be relative to the skill resources/ directory. ' +
        'Symlinks, absolute paths and parent traversal are rejected. Output is truncated to 50KiB.',
      input: createZodValidator(INPUT_SCHEMA),
      outputSchema: TOOL_RESULT_SCHEMA,
      source: 'skill',
    },
    run: (input: unknown, _context: ToolContext): Promise<ToolResult> =>
      runReadResource(input as ReadResourceInput, deps),
  };
}
