import type { Dirent } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import {
  MAX_SKILL_BODY_BYTES,
  MAX_SKILL_DESCRIPTION_CHARS,
  SKILL_ID_PATTERN,
  SkillLoadError,
  toSkillSummary,
  type LoadedSkill,
  type SkillFrontmatter,
  type SkillRegistryView,
  type SkillSummary,
} from './types.js';

export type {
  LoadedSkill,
  SkillFrontmatter,
  SkillRegistryView,
  SkillSummary,
} from './types.js';
export { SkillLoadError, toSkillSummary } from './types.js';

/** Inputs accepted by {@link loadSkills}. */
export interface LoadSkillsInput {
  /** Absolute directory of user-level skills, or empty string to skip. */
  readonly userSkills: string;
  /** Absolute directory of project-level skills, or empty string to skip. */
  readonly projectSkills: string;
}

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u;
const SKILL_FILE_NAME = 'SKILL.md';

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 'ENOENT'
  );
}

/** Builds a redacted domain error referencing the Skill name only. */
function loaderError(skillName: string, reason: string): SkillLoadError {
  return new SkillLoadError(skillName, reason);
}

/** Splits a `SKILL.md` into its YAML frontmatter and Markdown body. */
function splitFrontmatter(
  contents: string,
  skillName: string,
): { readonly frontmatter: string; readonly body: string } {
  const match = FRONTMATTER_PATTERN.exec(contents);
  if (!match?.[1] || match[2] === undefined) {
    throw loaderError(skillName, 'missing YAML frontmatter');
  }
  return { frontmatter: match[1], body: match[2] };
}

function safeParseYaml(frontmatter: string, skillName: string): unknown {
  try {
    return parse(frontmatter);
  } catch {
    throw loaderError(skillName, 'frontmatter is not valid YAML');
  }
}

function validateFrontmatter(parsed: unknown, skillName: string): SkillFrontmatter {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw loaderError(skillName, 'frontmatter must be a YAML mapping');
  }
  const record = parsed as Record<string, unknown>;
  const { name, description } = record;
  if (typeof name !== 'string' || typeof description !== 'string') {
    throw loaderError(skillName, 'frontmatter requires string name and description');
  }
  return { name, description };
}

function assertNameMatchesDir(name: string, dirName: string): void {
  if (!SKILL_ID_PATTERN.test(name)) {
    throw loaderError(name, 'name must match the identifier grammar');
  }
  if (dirName !== name) {
    // Report the on-disk directory name: that is the actionable identifier a
    // user must rename, and it stays stable regardless of the frontmatter typo.
    throw loaderError(dirName, 'frontmatter name must equal the directory name');
  }
}

function assertDescriptionSize(description: string, name: string): void {
  if (description.length > MAX_SKILL_DESCRIPTION_CHARS) {
    throw loaderError(name, `description exceeds ${MAX_SKILL_DESCRIPTION_CHARS} characters`);
  }
}

function assertBodySize(body: string, name: string): void {
  if (Buffer.byteLength(body, 'utf8') > MAX_SKILL_BODY_BYTES) {
    throw loaderError(name, `body exceeds ${MAX_SKILL_BODY_BYTES} bytes`);
  }
}

/** Reads and validates a single `SKILL.md`, decoding UTF-8 fatally. */
async function loadSkillFile(
  skillDir: string,
  dirName: string,
  source: 'user' | 'project',
): Promise<LoadedSkill> {
  const filePath = join(skillDir, SKILL_FILE_NAME);
  let raw: Buffer;
  let size: number;
  try {
    const stats = await stat(filePath);
    if (!stats.isFile()) throw new Error('not a file');
    size = stats.size;
    raw = await readFile(filePath);
  } catch (error) {
    if (error instanceof SkillLoadError) throw error;
    throw loaderError(dirName, 'cannot read SKILL.md');
  }
  if (size === 0) throw loaderError(dirName, 'SKILL.md is empty');

  let contents: string;
  try {
    // Fatal UTF-8 decoding rejects invalid byte sequences up front.
    contents = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    throw loaderError(dirName, 'SKILL.md must be valid UTF-8');
  }
  // NUL is a valid UTF-8 code point but has no place in a Skill document;
  // reject it explicitly so binary content cannot sneak through (SPEC §9).
  if (contents.includes('\u0000')) {
    throw loaderError(dirName, 'SKILL.md must not contain NUL bytes');
  }

  const { frontmatter, body } = splitFrontmatter(contents, dirName);
  const parsed = safeParseYaml(frontmatter, dirName);
  const { name, description } = validateFrontmatter(parsed, dirName);
  assertNameMatchesDir(name, dirName);
  assertDescriptionSize(description, name);
  assertBodySize(body, name);

  return Object.freeze({
    name,
    description,
    root: skillDir,
    body,
    filePath,
    source,
  });
}

/** Lists Skill directories (`<dir>/<name>/`) under one layer, sorted by name. */
async function listSkillDirs(dir: string): Promise<readonly string[]> {
  if (!dir) return [];
  let entries: readonly Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw loaderError(basename(dir), 'cannot list skills directory');
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Loads every Skill from a single layer, surfacing validation errors. */
async function loadLayer(
  dir: string,
  source: 'user' | 'project',
): Promise<readonly LoadedSkill[]> {
  const dirNames = await listSkillDirs(dir);
  const skills: LoadedSkill[] = [];
  const seen = new Set<string>();
  for (const dirName of dirNames) {
    const skill = await loadSkillFile(join(dir, dirName), dirName, source);
    if (seen.has(skill.name)) {
      throw loaderError(skill.name, `duplicate skill in ${source} level`);
    }
    seen.add(skill.name);
    skills.push(skill);
  }
  return skills;
}

/**
 * Builds a frozen {@link SkillRegistryView} for one generation.
 *
 * Resolution order (SPEC §9.1):
 *   1. project-level Skills override user-level Skills of the same name;
 *   2. a duplicate name *within the same layer* fails candidate generation;
 *   3. {@link SkillRegistryView.list} returns opaque metadata summaries only
 *      (never bodies), so a serialized listing cannot leak active context.
 *
 * Loader errors never include the offending body; only the Skill name and a
 * generic reason are echoed (SPEC §13).
 */
export async function loadSkills(input: LoadSkillsInput): Promise<SkillRegistryView> {
  const [userSkills, projectSkills] = await Promise.all([
    loadLayer(input.userSkills, 'user'),
    loadLayer(input.projectSkills, 'project'),
  ]);

  const byName = new Map<string, LoadedSkill>();
  for (const skill of userSkills) byName.set(skill.name, skill);
  for (const skill of projectSkills) byName.set(skill.name, skill);

  const summaries: readonly SkillSummary[] = Object.freeze(
    [...byName.values()].map(toSkillSummary),
  );

  return Object.freeze({
    list: (): readonly SkillSummary[] => summaries,
    get: (name: string): LoadedSkill | undefined => byName.get(name),
  });
}
