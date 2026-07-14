/**
 * Read-only Skill status projection consumed by `/skill list`.
 *
 * Only metadata (name + description) is exposed here: Skill bodies are injected
 * per-turn through internal extension context and must never appear in the
 * status display (SPEC §9.3).
 */
export interface SkillSummary {
  readonly name: string;
  readonly description: string;
}

/**
 * Supplies the discovered and active Skill projections for the active
 * generation. `active()` returns names only, mirroring what the session state
 * tracks.
 */
export interface SkillStatusProvider {
  list(): readonly SkillSummary[];
  active(): readonly string[];
}

/** Renders the `/skill list` display, separating discovered and active skills. */
export function describeSkillStatus(
  skills: readonly SkillSummary[],
  active: readonly string[],
): string {
  const activeSet = new Set(active);
  const lines: string[] = ['Skills:'];
  if (skills.length === 0) {
    lines.push('  (none discovered)');
    return lines.join('\n');
  }
  for (const skill of skills) {
    const marker = activeSet.has(skill.name) ? ' [active]' : '';
    lines.push(`  ${skill.name}${marker} — ${skill.description}`);
  }
  if (active.length > 0) {
    lines.push(`Active skills: ${active.join(', ')}`);
  }
  return lines.join('\n');
}
