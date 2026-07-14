import {
  MAX_ACTIVE_SKILL_BODY_BYTES,
  MAX_ACTIVE_SKILLS,
  type SkillActivation,
} from './types.js';

export { MAX_ACTIVE_SKILL_BODY_BYTES, MAX_ACTIVE_SKILLS } from './types.js';

/**
 * Immutable session-level Skill state (SPEC §5.2/§9.2).
 *
 * Active skills live outside the reloadable generation: they survive a config
 * reload and are only deactivated when the new generation no longer exposes
 * them. Both arrays are frozen; every transition returns a brand-new state.
 */
export interface SessionExtensionState {
  /** Names of the currently active Skills, in activation order. */
  readonly activeSkillNames: readonly string[];
  /** Bodies of the active Skills, aligned with {@link activeSkillNames}. */
  readonly sessionContext: readonly string[];
}

/** Result of reconciling active skills against a reloaded generation. */
export interface DeactivationResult {
  readonly state: SessionExtensionState;
  /** Redacted notices, one per deactivated Skill name. */
  readonly notices: readonly string[];
}

/** Constructs an empty, frozen {@link SessionExtensionState}. */
export function createSessionExtensionState(): SessionExtensionState {
  return Object.freeze({
    activeSkillNames: Object.freeze([]),
    sessionContext: Object.freeze([]),
  });
}

function freezeState(
  activeSkillNames: readonly string[],
  sessionContext: readonly string[],
): SessionExtensionState {
  return Object.freeze({
    activeSkillNames: Object.freeze([...activeSkillNames]),
    sessionContext: Object.freeze([...sessionContext]),
  });
}

function totalBodySize(bodies: readonly string[]): number {
  let total = 0;
  for (const body of bodies) total += Buffer.byteLength(body, 'utf8');
  return total;
}

/**
 * Activates a Skill for subsequent turns (SPEC §9.2).
 *
 * Re-activating an already-active Skill is idempotent: the same state is
 * returned without re-appending the body. Activation never mutates the input
 * state; it either returns a new frozen state or throws, leaving the original
 * untouched.
 *
 * @throws {Error} when activating would exceed {@link MAX_ACTIVE_SKILLS} or the
 *   cumulative {@link MAX_ACTIVE_SKILL_BODY_BYTES} limit. The error message
 *   includes the offending limit number so the caller can surface it verbatim.
 */
export function activateSkill(
  state: SessionExtensionState,
  skill: SkillActivation,
): SessionExtensionState {
  if (state.activeSkillNames.includes(skill.name)) {
    return state;
  }
  const nextCount = state.activeSkillNames.length + 1;
  if (nextCount > MAX_ACTIVE_SKILLS) {
    throw new Error(
      `Cannot activate skill "${skill.name}": at most ${MAX_ACTIVE_SKILLS}/${MAX_ACTIVE_SKILLS} skills may be active`,
    );
  }
  const projectedBodies = [...state.sessionContext, skill.body];
  if (totalBodySize(projectedBodies) > MAX_ACTIVE_SKILL_BODY_BYTES) {
    // The limit is echoed in both KiB (human-readable) and bytes so callers and
    // tests can match a stable, redacted number regardless of unit (SPEC §9.1).
    throw new Error(
      `Cannot activate skill "${skill.name}": active body total would exceed ${MAX_ACTIVE_SKILL_BODY_BYTES}/${MAX_ACTIVE_SKILL_BODY_BYTES} bytes (256KiB)`,
    );
  }
  return freezeState([...state.activeSkillNames, skill.name], projectedBodies);
}

/**
 * Deactivates a Skill so it no longer contributes to later turns (SPEC §9.2).
 *
 * Disabling an unknown name is a no-op and returns the input state unchanged.
 */
export function disableSkill(
  state: SessionExtensionState,
  name: string,
): SessionExtensionState {
  const index = state.activeSkillNames.indexOf(name);
  if (index === -1) return state;
  const activeSkillNames = state.activeSkillNames.filter((_, idx) => idx !== index);
  const sessionContext = state.sessionContext.filter((_, idx) => idx !== index);
  return freezeState(activeSkillNames, sessionContext);
}

/**
 * Reconciles active skills against a reloaded generation (SPEC §5.2/§9.2).
 *
 * When a reload removes a previously-activated Skill, that Skill is dropped
 * from the active set and a redacted deactivation notice is produced. The
 * original state is never mutated; if every active Skill is still present the
 * same state reference is returned with an empty notice list.
 */
export function deactivateMissingSkills(
  state: SessionExtensionState,
  remaining: readonly SkillActivation[],
): DeactivationResult {
  const remainingNames = new Set(remaining.map((skill) => skill.name));
  const keptNames: string[] = [];
  const keptBodies: string[] = [];
  const notices: string[] = [];
  state.activeSkillNames.forEach((name, index) => {
    if (remainingNames.has(name)) {
      keptNames.push(name);
      keptBodies.push(state.sessionContext[index] as string);
    } else {
      notices.push(`Skill "${name}" deactivated: no longer available after reload`);
    }
  });
  if (notices.length === 0) {
    return { state, notices: Object.freeze([]) };
  }
  return { state: freezeState(keptNames, keptBodies), notices: Object.freeze(notices) };
}
