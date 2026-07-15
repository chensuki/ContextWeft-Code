import { describe, expect, it } from 'vitest';
import { composeTurnContext } from '../../../src/core/prompt/composer.js';
import type { SessionExtensionState } from '../../../src/extensions/skills/session-state.js';
import type { SkillRegistryView } from '../../../src/extensions/skills/types.js';

const EMPTY_SKILLS: SkillRegistryView = Object.freeze({
  list: () => Object.freeze([]),
  get: () => undefined,
});

describe('composeTurnContext SessionStart context', () => {
  it('injects untrusted SessionStart context when no Skills exist', () => {
    const session = {
      activeSkillNames: Object.freeze([]),
      sessionContext: Object.freeze([]),
      hookContext: Object.freeze(['workspace policy']),
    } as SessionExtensionState;

    const messages = composeTurnContext(EMPTY_SKILLS, session);

    expect(messages).toHaveLength(1);
    expect(messages[0]?.visibility).toBe('internal');
    expect(String(messages[0]?.content)).toContain('<session_hook_context>');
    expect(String(messages[0]?.content)).toContain('workspace policy');
    expect(String(messages[0]?.content)).toContain('untrusted');
  });
});
