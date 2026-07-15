import { MAX_ACTIVE_SKILL_BODY_BYTES, MAX_ACTIVE_SKILLS, type SkillActivation } from './types.js';
import { redactSensitive } from '../../lib/logger.js';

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
  /** Redacted SessionStart Hook context, independent from Skill body alignment. */
  readonly hookContext: readonly string[];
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
    hookContext: Object.freeze([]),
  });
}

function freezeState(
  activeSkillNames: readonly string[],
  sessionContext: readonly string[],
  hookContext: readonly string[],
): SessionExtensionState {
  return Object.freeze({
    activeSkillNames: Object.freeze([...activeSkillNames]),
    sessionContext: Object.freeze([...sessionContext]),
    hookContext: Object.freeze([...hookContext]),
  });
}

/** Appends redacted SessionStart context without affecting active Skill alignment. */
export function appendSessionHookContext(
  state: SessionExtensionState,
  context: string,
): SessionExtensionState {
  const redacted = redactSensitive(context);
  if (typeof redacted !== 'string' || redacted.length === 0) return state;
  return freezeState(state.activeSkillNames, state.sessionContext, [
    ...state.hookContext,
    redacted,
  ]);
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
  return freezeState([...state.activeSkillNames, skill.name], projectedBodies, state.hookContext);
}

/**
 * Deactivates a Skill so it no longer contributes to later turns (SPEC §9.2).
 *
 * Disabling an unknown name is a no-op and returns the input state unchanged.
 */
export function disableSkill(state: SessionExtensionState, name: string): SessionExtensionState {
  const index = state.activeSkillNames.indexOf(name);
  if (index === -1) return state;
  const activeSkillNames = state.activeSkillNames.filter((_, idx) => idx !== index);
  const sessionContext = state.sessionContext.filter((_, idx) => idx !== index);
  return freezeState(activeSkillNames, sessionContext, state.hookContext);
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
  const remainingByName = new Map(remaining.map((skill) => [skill.name, skill]));
  const keptNames: string[] = [];
  const keptBodies: string[] = [];
  const notices: string[] = [];
  state.activeSkillNames.forEach((name) => {
    const fresh = remainingByName.get(name);
    if (fresh !== undefined) {
      keptNames.push(name);
      // EVAL-003: refresh the body from the new generation so that a same-named
      // Skill whose content changed after reload uses the new body.
      keptBodies.push(fresh.body);
    } else {
      notices.push(`Skill "${name}" deactivated: no longer available after reload`);
    }
  });
  if (notices.length === 0) {
    // Even without deactivations, bodies may have changed — rebuild if different.
    const bodiesChanged = keptBodies.some((body, i) => body !== state.sessionContext[i]);
    if (!bodiesChanged) return { state, notices: Object.freeze([]) };
    return {
      state: freezeState(keptNames, keptBodies, state.hookContext),
      notices: Object.freeze([]),
    };
  }
  return {
    state: freezeState(keptNames, keptBodies, state.hookContext),
    notices: Object.freeze(notices),
  };
}

/**
 * Mutable, factory-injected holder of the {@link SessionExtensionState}.
 *
 * The Skill tools (UseSkill / ReadSkillResource) need to read and mutate the
 * session active-set during a turn, but the Agent Loop's generic
 * {@link ToolContext} must stay skill-agnostic. This controller is the narrow
 * seam between them: {@link createUseSkillTool} and
 * {@link createReadSkillResourceTool} receive it through their factory closure
 * rather than through module-level globals or a widened ToolContext.
 *
 * Each mutating method replaces the internal state with a new frozen snapshot;
 * {@link snapshot} always returns the current immutable view, so callers that
 * capture it (e.g. {@link composeTurnContext}) keep observing the value they
 * saw even if a later activation changes the controller.
 */
export interface SessionExtensionController {
  /** Returns the current immutable session state (never mutated in place). */
  snapshot(): SessionExtensionState;
  /**
   * Activates a Skill for subsequent turns (SPEC §9.2).
   *
   * @throws {Error} when the activation would exceed the count or body limits.
   *   The controller state is left unchanged on failure.
   */
  activate(skill: SkillActivation): void;
  /** Deactivates a Skill so it no longer contributes to later turns. */
  disable(name: string): void;
  /** Replaces the internal state wholesale (used after reload reconciliation). */
  replace(state: SessionExtensionState): void;
}

/**
 * Creates a {@link SessionExtensionController} starting from an empty state.
 *
 * The controller holds the only mutable reference; every {@link snapshot} call
 * hands out the same frozen state object until the next mutation.
 */
export function createSessionExtensionController(
  initial: SessionExtensionState = createSessionExtensionState(),
): SessionExtensionController {
  let current = initial;
  return {
    snapshot(): SessionExtensionState {
      return current;
    },
    activate(skill: SkillActivation): void {
      current = activateSkill(current, skill);
    },
    disable(name: string): void {
      current = disableSkill(current, name);
    },
    replace(state: SessionExtensionState): void {
      current = state;
    },
  };
}
