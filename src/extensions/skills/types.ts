/**
 * Shared type definitions for the M2 Skill subsystem (SPEC §9).
 *
 * Skills live in `<skills-root>/<name>/SKILL.md`. Only metadata
 * ({@link SkillSummary}) is exposed through the registry listing; the body is
 * handed to the Agent Loop exclusively through per-turn internal extension
 * context, never through status display or logs. This keeps the loader,
 * registry and session-state modules free of React/Agent-Loop dependencies.
 */

/**
 * Identifier grammar shared by Command/Skill/MCP/Hook IDs (SPEC §6.3).
 * Re-declared here so the skills module has no upward import on the command
 * subsystem; the two copies are intentionally identical.
 */
export const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

/** Maximum size of a `SKILL.md` body before it is rejected (SPEC §9.1). */
export const MAX_SKILL_BODY_BYTES = 64 * 1024;

/** Maximum length of a Skill `description` frontmatter value (SPEC §9.1). */
export const MAX_SKILL_DESCRIPTION_CHARS = 500;

/**
 * Maximum number of Skills that may be simultaneously active in one session
 * (SPEC §9.1).
 */
export const MAX_ACTIVE_SKILLS = 8;

/** Maximum cumulative body size of all active Skills (SPEC §9.1). */
export const MAX_ACTIVE_SKILL_BODY_BYTES = 256 * 1024;

/** Frontmatter fields parsed from a `SKILL.md` file. */
export interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
}

/**
 * A fully validated Skill loaded from disk.
 *
 * `body` and `root` are intentionally not part of {@link SkillSummary}: callers
 * that only need the listing projection should use {@link toSkillSummary}.
 */
export interface LoadedSkill {
  /** Skill name; equals the parent directory name. */
  readonly name: string;
  /** Human-readable description (≤ {@link MAX_SKILL_DESCRIPTION_CHARS}). */
  readonly description: string;
  /** Absolute path of the Skill directory (the `<name>` folder). */
  readonly root: string;
  /** Raw Markdown body, ≤ {@link MAX_SKILL_BODY_BYTES} UTF-8 bytes. */
  readonly body: string;
  /** Absolute path of the `SKILL.md` file. */
  readonly filePath: string;
  /** Which configuration layer the Skill was loaded from. */
  readonly source: 'user' | 'project';
}

/**
 * Minimal input required to activate a Skill against a session.
 *
 * Session activation only consumes the body and the Skill name; it never reads
 * the on-disk root or source layer. Accepting this narrower shape keeps the
 * session-state module decoupled from the loader and lets callers construct
 * activation inputs from plain objects.
 */
export interface SkillActivation {
  readonly name: string;
  readonly body: string;
}

/** Opaque metadata projection exposed by listing and status display. */
export interface SkillSummary {
  readonly name: string;
  readonly description: string;
}

/** Read-only view over the merged Skill set for a generation (SPEC §9.2). */
export interface SkillRegistryView {
  /** Returns metadata-only summaries; never includes bodies. */
  list(): readonly SkillSummary[];
  /** Returns the full Skill (with body) for activation, or `undefined`. */
  get(name: string): LoadedSkill | undefined;
}

/**
 * Domain error raised when a `SKILL.md` cannot be loaded or a session-level
 * activation constraint is violated.
 *
 * Messages deliberately avoid embedding the offending body, frontmatter values
 * beyond the Skill name, or expanded context — only the Skill name/directory
 * and a generic reason are echoed (SPEC §13 redaction rules).
 */
export class SkillLoadError extends Error {
  readonly skillName: string;

  constructor(skillName: string, reason: string) {
    super(`Cannot load skill "${skillName}": ${reason}`);
    this.name = 'SkillLoadError';
    this.skillName = skillName;
  }
}

/** Projects a {@link LoadedSkill} to its opaque {@link SkillSummary} form. */
export function toSkillSummary(skill: LoadedSkill): SkillSummary {
  return Object.freeze({ name: skill.name, description: skill.description });
}
