import { SkillLoadError, toSkillSummary, type LoadedSkill, type SkillRegistryView, type SkillSummary } from './types.js';

export type { LoadedSkill, SkillRegistryView, SkillSummary } from './types.js';
export { SkillLoadError, toSkillSummary } from './types.js';

/**
 * Builds a frozen {@link SkillRegistryView} from an already-loaded Skill set.
 *
 * This is the in-memory entry point used by tests, the Task 8 Skill tools and
 * the SessionStart wiring when skills have been resolved through
 * {@link loadSkills} or constructed directly. It enforces the same invariants
 * as the on-disk loader:
 *   - duplicate names within the supplied set fail (SPEC §9.1);
 *   - {@link SkillRegistryView.list} exposes opaque metadata only.
 *
 * The resulting view is immutable and shares no mutable state with the input.
 */
export function createSkillRegistry(skills: readonly LoadedSkill[]): SkillRegistryView {
  const byName = new Map<string, LoadedSkill>();
  for (const skill of skills) {
    if (byName.has(skill.name)) {
      throw new SkillLoadError(skill.name, 'duplicate skill name');
    }
    byName.set(skill.name, skill);
  }

  const summaries: readonly SkillSummary[] = Object.freeze(
    [...byName.values()].map(toSkillSummary),
  );

  return Object.freeze({
    list: (): readonly SkillSummary[] => summaries,
    get: (name: string): LoadedSkill | undefined => byName.get(name),
  });
}
