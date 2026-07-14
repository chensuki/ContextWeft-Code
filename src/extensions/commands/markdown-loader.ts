import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { expandTemplate } from './template.js';
import { CommandParseError } from './parser.js';
import {
  COMMAND_ID_PATTERN,
  MAX_COMMAND_BODY_BYTES,
  type CommandArgumentValues,
  type LoadedMarkdownCommand,
} from './types.js';

export type { LoadedMarkdownCommand, CommandArgumentValues } from './types.js';

/** Inputs accepted by {@link loadMarkdownCommands}. */
export interface LoadMarkdownCommandsInput {
  /** Absolute directory of user-level commands, or empty string to skip. */
  readonly userCommands: string;
  /** Absolute directory of project-level commands, or empty string to skip. */
  readonly projectCommands: string;
}

interface ParsedFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string | undefined;
}

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u;

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 'ENOENT'
  );
}

/** Builds a domain error referencing the file basename only (never its body). */
function loaderError(filePath: string, reason: string): CommandParseError {
  return new CommandParseError(`Cannot load command "${basename(filePath)}": ${reason}`);
}

/** Splits a Markdown Command into its YAML frontmatter and body. */
function splitFrontmatter(contents: string, filePath: string): { readonly frontmatter: string; readonly body: string } {
  const match = FRONTMATTER_PATTERN.exec(contents);
  if (!match?.[1] || match[2] === undefined) {
    throw loaderError(filePath, 'missing YAML frontmatter');
  }
  return { frontmatter: match[1], body: match[2] };
}

function validateFrontmatter(parsed: unknown, filePath: string): ParsedFrontmatter {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw loaderError(filePath, 'frontmatter must be a YAML mapping');
  }
  const record = parsed as Record<string, unknown>;
  const { name, description, argumentHint } = record;
  if (typeof name !== 'string' || typeof description !== 'string') {
    throw loaderError(filePath, 'frontmatter requires string name and description');
  }
  if (argumentHint !== undefined && typeof argumentHint !== 'string') {
    throw loaderError(filePath, 'argumentHint must be a string');
  }
  return { name, description, argumentHint };
}

function assertBodySize(body: string, filePath: string): void {
  if (Buffer.byteLength(body, 'utf8') > MAX_COMMAND_BODY_BYTES) {
    throw loaderError(filePath, `body exceeds ${MAX_COMMAND_BODY_BYTES} bytes`);
  }
}

/** Confirms the frontmatter name matches the file stem and is a valid identifier. */
function assertNameMatchesFile(name: string, filePath: string): void {
  if (!COMMAND_ID_PATTERN.test(name)) {
    throw loaderError(filePath, 'name must match the identifier grammar');
  }
  const stem = basename(filePath).replace(/\.md$/u, '');
  if (stem !== name) {
    throw loaderError(filePath, 'frontmatter name must equal the file stem');
  }
}

/** Reads and validates a single Markdown Command file. */
async function loadCommandFile(filePath: string): Promise<LoadedMarkdownCommand> {
  let contents: string;
  let size: number;
  try {
    const stats = await stat(filePath);
    if (!stats.isFile()) throw new Error('not a file');
    size = stats.size;
    const raw = await readFile(filePath);
    if (raw.byteLength > MAX_COMMAND_BODY_BYTES) {
      throw loaderError(filePath, `file exceeds ${MAX_COMMAND_BODY_BYTES} bytes`);
    }
    contents = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch (error) {
    if (error instanceof CommandParseError) throw error;
    throw loaderError(filePath, 'cannot read file');
  }
  if (size === 0) throw loaderError(filePath, 'empty file');

  const { frontmatter, body } = splitFrontmatter(contents, filePath);
  const parsed = safeParseYaml(frontmatter, filePath);
  const { name, description, argumentHint } = validateFrontmatter(parsed, filePath);
  assertNameMatchesFile(name, filePath);
  assertBodySize(body, filePath);

  const frozenFrontmatter = Object.freeze({
    name,
    description,
    ...(argumentHint !== undefined ? { argumentHint } : {}),
  });

  return Object.freeze({
    filePath,
    frontmatter: frozenFrontmatter,
    body,
    expand: (argumentValues: CommandArgumentValues): string => expandTemplate(body, argumentValues),
  });
}

function safeParseYaml(frontmatter: string, filePath: string): unknown {
  let parsed: unknown;
  try {
    parsed = parse(frontmatter);
  } catch {
    throw loaderError(filePath, 'frontmatter is not valid YAML');
  }
  return parsed;
}

/** Recursively lists `.md` files in `dir`, skipping directories that do not exist. */
async function listMarkdownFiles(dir: string): Promise<readonly string[]> {
  if (!dir) return [];
  try {
    const { readdir } = await import('node:fs/promises');
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(join(dir, entry.name));
      }
    }
    return files.sort();
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw loaderError(dir, 'cannot list command directory');
  }
}

/**
 * Loads Markdown Commands from the user and project command directories.
 *
 * The two directories are independent: project-level override resolution and
 * builtin-override authorization are the responsibility of the registry, so
 * this loader returns every parseable command and surfaces any validation
 * error (invalid YAML, name/identifier mismatch, oversized body) as a
 * {@link CommandParseError}. Errors never include the offending body or
 * frontmatter content, only the file stem and a generic reason.
 */
export async function loadMarkdownCommands(
  input: LoadMarkdownCommandsInput,
): Promise<readonly LoadedMarkdownCommand[]> {
  const [userFiles, projectFiles] = await Promise.all([
    listMarkdownFiles(input.userCommands),
    listMarkdownFiles(input.projectCommands),
  ]);
  const all = [...userFiles, ...projectFiles];
  const loaded: LoadedMarkdownCommand[] = [];
  for (const filePath of all) {
    loaded.push(await loadCommandFile(filePath));
  }
  return loaded;
}
