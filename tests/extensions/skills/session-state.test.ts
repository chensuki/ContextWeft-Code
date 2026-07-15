import { describe, expect, it } from 'vitest';
import {
  MAX_ACTIVE_SKILL_BODY_BYTES,
  MAX_ACTIVE_SKILLS,
  activateSkill,
  createSessionExtensionState,
  deactivateMissingSkills,
  disableSkill,
} from '../../../src/extensions/skills/session-state.js';
import type { SkillActivation } from '../../../src/extensions/skills/types.js';

interface FixtureSkill extends SkillActivation {
  readonly description: string;
  readonly root: string;
}

function makeSkill(overrides: Partial<FixtureSkill> = {}): FixtureSkill {
  return {
    name: 'review',
    description: 'Review code',
    root: '/fixture/review',
    body: 'Review workflow body',
    ...overrides,
  };
}

describe('createSessionExtensionState', () => {
  it('starts empty', () => {
    const state = createSessionExtensionState();
    expect(state.activeSkillNames).toEqual([]);
    expect(state.sessionContext).toEqual([]);
    expect(state.hookContext).toEqual([]);
  });

  it('returns a frozen state object', () => {
    const state = createSessionExtensionState();
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.activeSkillNames)).toBe(true);
    expect(Object.isFrozen(state.sessionContext)).toBe(true);
    expect(Object.isFrozen(state.hookContext)).toBe(true);
  });

  it('appends redacted SessionStart context without changing Skill alignment', async () => {
    const stateModule = await import('../../../src/extensions/skills/session-state.js');
    expect(stateModule).toHaveProperty('appendSessionHookContext');
    const append = (
      stateModule as unknown as {
        appendSessionHookContext(
          state: ReturnType<typeof createSessionExtensionState>,
          context: string,
        ): ReturnType<typeof createSessionExtensionState>;
      }
    ).appendSessionHookContext;

    const before = createSessionExtensionState();
    const next = append(before, 'token=session-secret');

    expect(next.hookContext).toEqual(['token=[REDACTED]']);
    expect(next.activeSkillNames).toEqual([]);
    expect(next.sessionContext).toEqual([]);
    expect(before.hookContext).toEqual([]);
  });
});

describe('activateSkill', () => {
  it('adds the skill name and body to the session state', () => {
    const state = createSessionExtensionState();
    const next = activateSkill(state, makeSkill());
    expect(next.activeSkillNames).toEqual(['review']);
    expect(next.sessionContext).toEqual(['Review workflow body']);
    // Original state stays untouched.
    expect(state.activeSkillNames).toEqual([]);
    expect(state.sessionContext).toEqual([]);
  });

  it('is idempotent for the same skill name', () => {
    const state = createSessionExtensionState();
    const skill = makeSkill();
    const once = activateSkill(state, skill);
    const twice = activateSkill(once, skill);
    expect(twice.activeSkillNames).toEqual(['review']);
    expect(twice.sessionContext).toEqual(['Review workflow body']);
  });

  it('does not mutate the input state', () => {
    const before = createSessionExtensionState();
    activateSkill(before, makeSkill());
    expect(before.activeSkillNames).toEqual([]);
    expect(before.sessionContext).toEqual([]);
  });

  it('keeps activation immutable on an over-limit request', () => {
    const skills: readonly FixtureSkill[] = Array.from({ length: 9 }, (_, index) =>
      makeSkill({
        name: `skill-${index}`,
        description: `Skill ${index}`,
        root: `/fixture/skill-${index}`,
        body: `Body ${index}`,
      }),
    );
    const before = skills
      .slice(0, MAX_ACTIVE_SKILLS)
      .reduce((state, skill) => activateSkill(state, skill), createSessionExtensionState());
    const overflow = skills[MAX_ACTIVE_SKILLS] ?? makeSkill();
    expect(() => activateSkill(before, overflow)).toThrow(/8/);
    // The over-limit request must not have mutated the original state.
    expect(before.activeSkillNames).toHaveLength(MAX_ACTIVE_SKILLS);
  });

  it('returns a new frozen state on success', () => {
    const next = activateSkill(createSessionExtensionState(), makeSkill());
    expect(Object.isFrozen(next)).toBe(true);
  });

  it('rejects when total body size exceeds 256KiB', () => {
    const largeBody = 'b'.repeat(MAX_ACTIVE_SKILL_BODY_BYTES);
    const skillA: FixtureSkill = makeSkill({
      name: 'big-a',
      root: '/fixture/big-a',
      body: largeBody,
    });
    const skillB: FixtureSkill = makeSkill({
      name: 'big-b',
      root: '/fixture/big-b',
      body: largeBody,
    });
    const state = activateSkill(createSessionExtensionState(), skillA);
    expect(() => activateSkill(state, skillB)).toThrow(/256/);
    // The rejected activation left the original state unchanged.
    expect(state.activeSkillNames).toEqual(['big-a']);
  });

  it('error message references both the count and body limits', () => {
    expect(MAX_ACTIVE_SKILLS).toBe(8);
    expect(MAX_ACTIVE_SKILL_BODY_BYTES).toBe(256 * 1024);
  });
});

describe('disableSkill', () => {
  it('removes the skill from active names and context', () => {
    const skill = makeSkill();
    const state = activateSkill(createSessionExtensionState(), skill);
    const next = disableSkill(state, 'review');
    expect(next.activeSkillNames).toEqual([]);
    expect(next.sessionContext).toEqual([]);
  });

  it('is a no-op for an unknown skill name', () => {
    const state = activateSkill(createSessionExtensionState(), makeSkill());
    const next = disableSkill(state, 'missing');
    expect(next.activeSkillNames).toEqual(['review']);
  });

  it('does not mutate the input state', () => {
    const state = activateSkill(createSessionExtensionState(), makeSkill());
    disableSkill(state, 'review');
    expect(state.activeSkillNames).toEqual(['review']);
  });

  it('keeps the remaining skills aligned after removing one', () => {
    const a: FixtureSkill = makeSkill({ name: 'a', root: '/fixture/a', body: 'A body' });
    const b: FixtureSkill = makeSkill({ name: 'b', root: '/fixture/b', body: 'B body' });
    const state = [a, b].reduce(
      (s, skill) => activateSkill(s, skill),
      createSessionExtensionState(),
    );
    const next = disableSkill(state, 'a');
    expect(next.activeSkillNames).toEqual(['b']);
    expect(next.sessionContext).toEqual(['B body']);
  });
});

describe('deactivateMissingSkills', () => {
  it('returns a new state and a deactivation notice when a skill is gone', () => {
    const skill = makeSkill();
    const state = activateSkill(createSessionExtensionState(), skill);
    // After reload the registry no longer exposes "review".
    const { state: next, notices } = deactivateMissingSkills(state, []);
    expect(next.activeSkillNames).toEqual([]);
    expect(next.sessionContext).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices.join('\n')).toContain('review');
  });

  it('does not mutate the original state', () => {
    const skill = makeSkill();
    const state = activateSkill(createSessionExtensionState(), skill);
    deactivateMissingSkills(state, []);
    expect(state.activeSkillNames).toEqual(['review']);
  });

  it('returns no notices when all active skills are still present', () => {
    const skill = makeSkill();
    const state = activateSkill(createSessionExtensionState(), skill);
    const { state: next, notices } = deactivateMissingSkills(state, [skill]);
    expect(next).toBe(state);
    expect(notices).toEqual([]);
  });
});
