import { describe, expect, it } from 'vitest';
import { composeTurnContext } from '../../../src/core/prompt/composer.js';
import { buildRuntimeContext, buildSystemPrompt } from '../../../src/core/prompt/index.js';
import { createSkillRegistry } from '../../../src/extensions/skills/registry.js';
import {
  createSessionExtensionController,
} from '../../../src/extensions/skills/session-state.js';
import type { LoadedSkill } from '../../../src/extensions/skills/types.js';

function makeSkill(overrides: Partial<LoadedSkill> = {}): LoadedSkill {
  return Object.freeze({
    name: 'review',
    description: 'Review code',
    root: '/fixture/review',
    body: 'Review workflow',
    filePath: '/fixture/review/SKILL.md',
    source: 'user' as const,
    ...overrides,
  });
}

describe('prompt construction', () => {
  it('keeps dynamic runtime facts out of the stable system prompt', () => {
    const system = buildSystemPrompt();
    const runtime = buildRuntimeContext({ cwd: '/workspace/project', platform: 'linux' });

    expect(system).not.toContain('/workspace/project');
    expect(system).not.toContain('input_schema');
    expect(runtime).toMatchObject({ role: 'user', visibility: 'internal' });
    expect(JSON.stringify(runtime)).toContain('/workspace/project');
    expect(JSON.stringify(runtime)).toContain('linux');
  });

  it('keeps the stable system prompt free of skill content', () => {
    const system = buildSystemPrompt();
    const registry = createSkillRegistry([makeSkill({ body: 'Review workflow body' })]);
    const session = createSessionExtensionController();
    session.activate({ name: 'review', body: 'Review workflow body' });
    const extension = composeTurnContext(registry, session.snapshot());

    expect(system).not.toContain('Review workflow body');
    expect(system).not.toContain('skill');
    expect(JSON.stringify(extension)).toContain('Review workflow body');
    expect(extension.every((message) => message.visibility === 'internal')).toBe(true);
  });

  it('composes extension context as internal messages only', () => {
    const registry = createSkillRegistry([makeSkill()]);
    const session = createSessionExtensionController();
    session.activate({ name: 'review', body: 'Review workflow' });

    const messages = composeTurnContext(registry, session.snapshot());

    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((message) => message.visibility === 'internal')).toBe(true);
    expect(messages.every((message) => message.role === 'user')).toBe(true);
  });
});
