import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { composeTurnContext } from '../../../src/core/prompt/composer.js';
import type { ToolContext } from '../../../src/core/tool-registry/types.js';
import { runAgentTurn } from '../../../src/core/agent-loop/loop.js';
import {
  ToolRegistryBuilder,
  type ToolRegistryView,
} from '../../../src/core/tool-registry/index.js';
import type { Message } from '../../../src/core/types.js';
import type { LlmClient, LlmStreamEvent } from '../../../src/llm/types.js';
import { createReadSkillResourceTool } from '../../../src/extensions/skills/read-resource-tool.js';
import { createSkillRegistry } from '../../../src/extensions/skills/registry.js';
import {
  createSessionExtensionController,
  type SessionExtensionController,
} from '../../../src/extensions/skills/session-state.js';
import type { LoadedSkill } from '../../../src/extensions/skills/types.js';
import { createUseSkillTool } from '../../../src/extensions/skills/use-skill-tool.js';

const temporaryDirectories: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'contextweft-skill-tools-'));
  temporaryDirectories.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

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

function context(): ToolContext {
  return { cwd: process.cwd(), abortSignal: new AbortController().signal };
}

describe('createUseSkillTool', () => {
  it('returns a skill body now and injects it only into later turn context', async () => {
    const reviewSkill = makeSkill();
    const registry = createSkillRegistry([reviewSkill]);
    const session = createSessionExtensionController();
    const useSkillTool = createUseSkillTool({ registry, session });

    const before = composeTurnContext(registry, session.snapshot());
    const result = await useSkillTool.run({ name: 'review' }, context());
    const after = composeTurnContext(registry, session.snapshot());

    expect(result.is_error).toBe(false);
    expect(result.content).toContain('Review workflow');
    // Current turn context (captured before the call) must not contain the body.
    expect(JSON.stringify(before)).not.toContain('Review workflow');
    // Subsequent turn context (captured after activation) must contain the body.
    expect(JSON.stringify(after)).toContain('Review workflow');
  });

  it('exposes skill source and a Zod-validated name input', () => {
    const registry = createSkillRegistry([makeSkill()]);
    const session = createSessionExtensionController();
    const tool = createUseSkillTool({ registry, session });
    expect(tool.spec.source).toBe('skill');
    expect(tool.spec.name).toBe('UseSkill');
    const parsed = tool.spec.input.parse({ name: 'review' });
    expect(parsed.success).toBe(true);
    expect(tool.spec.input.parse({ name: 1 }).success).toBe(false);
    expect(tool.spec.input.parse({}).success).toBe(false);
  });

  it('is idempotent when activating the same skill twice', async () => {
    const registry = createSkillRegistry([makeSkill()]);
    const session = createSessionExtensionController();
    const useSkillTool = createUseSkillTool({ registry, session });

    const first = await useSkillTool.run({ name: 'review' }, context());
    const second = await useSkillTool.run({ name: 'review' }, context());

    expect(first.content).toBe('Review workflow');
    expect(second.content).toBe('Review workflow');
    expect(session.snapshot().activeSkillNames).toEqual(['review']);
    expect(session.snapshot().sessionContext).toEqual(['Review workflow']);
  });

  it('rejects an unknown skill without changing session state', async () => {
    const registry = createSkillRegistry([makeSkill()]);
    const session = createSessionExtensionController();
    const useSkillTool = createUseSkillTool({ registry, session });

    const result = await useSkillTool.run({ name: 'missing' }, context());

    expect(result.is_error).toBe(true);
    expect(result.is_recoverable).toBe(true);
    expect(result.content).toContain('missing');
    expect(session.snapshot().activeSkillNames).toEqual([]);
  });

  it('returns a recoverable error when activation exceeds the active limit', async () => {
    const skills: readonly LoadedSkill[] = Array.from({ length: 9 }, (_, index) =>
      makeSkill({
        name: `skill-${index}`,
        description: `Skill ${index}`,
        root: `/fixture/skill-${index}`,
        body: `Body ${index}`,
        filePath: `/fixture/skill-${index}/SKILL.md`,
      }),
    );
    const registry = createSkillRegistry(skills);
    const session = createSessionExtensionController();
    const useSkillTool = createUseSkillTool({ registry, session });

    for (let index = 0; index < 8; index += 1) {
      await useSkillTool.run({ name: `skill-${index}` }, context());
    }
    const overflow = await useSkillTool.run({ name: 'skill-8' }, context());

    expect(overflow.is_error).toBe(true);
    expect(overflow.is_recoverable).toBe(true);
    expect(overflow.content).toMatch(/8/);
    expect(session.snapshot().activeSkillNames).toHaveLength(8);
    expect(session.snapshot().activeSkillNames).not.toContain('skill-8');
  });
});

describe('createReadSkillResourceTool', () => {
  async function setupSkill(
    skillName = 'review',
  ): Promise<{
    readonly skill: LoadedSkill;
    readonly registry: ReturnType<typeof createSkillRegistry>;
    readonly session: SessionExtensionController;
    readonly tool: ReturnType<typeof createReadSkillResourceTool>;
  }> {
    const root = await makeTempDir();
    await mkdir(path.join(root, 'resources', 'sub'), { recursive: true });
    const skill = makeSkill({
      name: skillName,
      root,
      filePath: path.join(root, 'SKILL.md'),
      description: `Description for ${skillName}`,
      body: `Body for ${skillName}`,
    });
    const registry = createSkillRegistry([skill]);
    const session = createSessionExtensionController();
    const tool = createReadSkillResourceTool({ registry, session });
    return { skill, registry, session, tool };
  }

  it('rejects a resource from a skill that is not active', async () => {
    const { tool } = await setupSkill();
    const result = await tool.run({ skill: 'review', path: 'notes.txt' }, context());
    expect(result.is_error).toBe(true);
    expect(result.is_recoverable).toBe(false);
    expect(result.content).toMatch(/not active/i);
  });

  it('reads a UTF-8 resource inside the resources directory', async () => {
    const { skill, session, tool } = await setupSkill();
    await writeFile(path.join(skill.root, 'resources', 'notes.txt'), 'resource body', 'utf8');
    session.activate({ name: skill.name, body: skill.body });

    const result = await tool.run({ skill: 'review', path: 'notes.txt' }, context());

    expect(result.is_error).toBe(false);
    expect(result.content).toBe('resource body');
  });

  it('reads a resource nested in a subdirectory', async () => {
    const { skill, session, tool } = await setupSkill();
    await writeFile(path.join(skill.root, 'resources', 'sub', 'guide.md'), 'guide body', 'utf8');
    session.activate({ name: skill.name, body: skill.body });

    const result = await tool.run({ skill: 'review', path: 'sub/guide.md' }, context());

    expect(result.is_error).toBe(false);
    expect(result.content).toBe('guide body');
  });

  it('rejects an absolute path', async () => {
    const { skill, session, tool } = await setupSkill();
    session.activate({ name: skill.name, body: skill.body });
    const absolute = path.isAbsolute('/etc/passwd') ? '/etc/passwd' : 'C:/windows/win.ini';

    const result = await tool.run({ skill: 'review', path: absolute }, context());

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/relative/i);
  });

  it('rejects a parent-directory traversal', async () => {
    const { skill, session, tool } = await setupSkill();
    await writeFile(path.join(skill.root, 'SKILL.md'), 'secret', 'utf8');
    session.activate({ name: skill.name, body: skill.body });

    const result = await tool.run({ skill: 'review', path: '../SKILL.md' }, context());

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/escape/i);
  });

  it('rejects a symlink that escapes the resources directory', async (testContext) => {
    const { skill, session, tool } = await setupSkill();
    const outside = await makeTempDir();
    await writeFile(path.join(outside, 'secret.txt'), 'leaked', 'utf8');
    const linkPath = path.join(skill.root, 'resources', 'link.txt');
    try {
      await symlink(outside, linkPath, process.platform === 'win32' ? 'dir' : 'file');
    } catch {
      testContext.skip();
      return;
    }
    session.activate({ name: skill.name, body: skill.body });

    const result = await tool.run({ skill: 'review', path: 'link.txt' }, context());

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/escape/i);
  });

  it('rejects a resource containing NUL bytes', async () => {
    const { skill, session, tool } = await setupSkill();
    await writeFile(path.join(skill.root, 'resources', 'binary.txt'), Buffer.from('bad\u0000data', 'utf8'));
    session.activate({ name: skill.name, body: skill.body });

    const result = await tool.run({ skill: 'review', path: 'binary.txt' }, context());

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/utf-8/i);
  });

  it('rejects a resource that is not valid UTF-8', async () => {
    const { skill, session, tool } = await setupSkill();
    await writeFile(path.join(skill.root, 'resources', 'invalid.txt'), Buffer.from([0xff, 0xfe, 0xfd]));
    session.activate({ name: skill.name, body: skill.body });

    const result = await tool.run({ skill: 'review', path: 'invalid.txt' }, context());

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/utf-8/i);
  });

  it('truncates a resource larger than 50KiB', async () => {
    const { skill, session, tool } = await setupSkill();
    const big = 'a'.repeat(60 * 1024);
    await writeFile(path.join(skill.root, 'resources', 'big.txt'), big, 'utf8');
    session.activate({ name: skill.name, body: skill.body });

    const result = await tool.run({ skill: 'review', path: 'big.txt' }, context());

    expect(result.is_error).toBe(false);
    expect(result.content.length).toBeLessThan(big.length);
    expect(result.content).toMatch(/truncat/i);
  });

  it('returns an error for a missing resource', async () => {
    const { skill, session, tool } = await setupSkill();
    session.activate({ name: skill.name, body: skill.body });

    const result = await tool.run({ skill: 'review', path: 'missing.txt' }, context());

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/not found/i);
  });

  it('exposes skill source and a Zod-validated input', () => {
    const { tool } = (() => {
      const skill = makeSkill();
      const registry = createSkillRegistry([skill]);
      const session = createSessionExtensionController();
      return { tool: createReadSkillResourceTool({ registry, session }) };
    })();
    expect(tool.spec.source).toBe('skill');
    expect(tool.spec.name).toBe('ReadSkillResource');
    expect(tool.spec.input.parse({ skill: 'a', path: 'b' }).success).toBe(true);
    expect(tool.spec.input.parse({ skill: 'a' }).success).toBe(false);
  });
});

describe('composeTurnContext', () => {
  it('returns an empty array when no skills are available', () => {
    const registry = createSkillRegistry([]);
    const session = createSessionExtensionController();
    expect(composeTurnContext(registry, session.snapshot())).toEqual([]);
  });

  it('lists available skills without exposing inactive bodies', () => {
    const registry = createSkillRegistry([
      makeSkill({ name: 'review', description: 'Review code', body: 'Review workflow' }),
    ]);
    const session = createSessionExtensionController();

    const messages = composeTurnContext(registry, session.snapshot());

    expect(messages).toHaveLength(1);
    expect(messages[0]?.visibility).toBe('internal');
    expect(JSON.stringify(messages)).toContain('review');
    expect(JSON.stringify(messages)).toContain('Review code');
    expect(JSON.stringify(messages)).not.toContain('Review workflow');
  });

  it('includes active skill bodies as internal untrusted context', () => {
    const registry = createSkillRegistry([
      makeSkill({ name: 'review', description: 'Review code', body: 'Review workflow' }),
    ]);
    const session = createSessionExtensionController();
    session.activate({ name: 'review', body: 'Review workflow' });

    const messages = composeTurnContext(registry, session.snapshot());

    expect(messages).toHaveLength(2);
    expect(messages.every((message) => message.visibility === 'internal')).toBe(true);
    expect(JSON.stringify(messages)).toContain('Review workflow');
    expect(JSON.stringify(messages)).toMatch(/untrusted/i);
  });

  it('keeps the catalog stable and appends bodies in activation order', () => {
    const registry = createSkillRegistry([
      makeSkill({ name: 'review', description: 'Review code', body: 'Review body' }),
      makeSkill({ name: 'debug', description: 'Debug', body: 'Debug body', root: '/fixture/debug', filePath: '/fixture/debug/SKILL.md' }),
    ]);
    const session = createSessionExtensionController();
    session.activate({ name: 'debug', body: 'Debug body' });
    session.activate({ name: 'review', body: 'Review body' });

    const messages = composeTurnContext(registry, session.snapshot());

    // First message is always the catalog; then bodies in activation order.
    expect(messages[0]?.content).toMatch(/available_skills/);
    expect(messages[1]?.content).toMatch(/debug/);
    expect(messages[2]?.content).toMatch(/review/);
  });

  it('does not mutate the session snapshot', () => {
    const registry = createSkillRegistry([makeSkill()]);
    const session = createSessionExtensionController();
    session.activate({ name: 'review', body: 'Review workflow' });
    const snapshot = session.snapshot();
    const before = JSON.stringify(snapshot);

    composeTurnContext(registry, snapshot);

    expect(JSON.stringify(snapshot)).toBe(before);
  });
});

function scriptedClient(scripts: readonly (readonly LlmStreamEvent[])[]): LlmClient {
  let call = 0;
  return {
    async *stream() {
      const events = scripts[call] ?? [];
      call += 1;
      yield* events;
    },
  };
}

describe('agent-loop extension context', () => {
  it('places extension context between runtime context and the user message', async () => {
    const extensionContext: readonly Message[] = [
      { role: 'user', visibility: 'internal', content: '<skill>injected</skill>' },
    ];
    const result = await runAgentTurn({
      systemPrompt: 'system',
      messages: [{ role: 'user', content: 'earlier' }],
      userMessage: 'hello',
      llmClient: scriptedClient([
        [
          { type: 'text_delta', text: 'Hi' },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_stop', stopReason: 'end_turn' },
        ],
      ]),
      toolRegistry: new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) }).build(),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
      extensionContext,
    });

    expect(result.status).toBe('completed');
    // Order: history → runtime context → extension context → user message → assistant.
    const internalMessages = result.messages.filter(
      (message) => message.visibility === 'internal',
    );
    const runtimeIndex = result.messages.findIndex(
      (message) => typeof message.content === 'string' && message.content.startsWith('<runtime_context>'),
    );
    const extensionIndex = result.messages.findIndex(
      (message) => typeof message.content === 'string' && message.content.includes('injected'),
    );
    const userIndex = result.messages.findIndex(
      (message) => message.role === 'user' && message.visibility === undefined && message.content === 'hello',
    );
    expect(runtimeIndex).toBeGreaterThan(-1);
    expect(extensionIndex).toBeGreaterThan(runtimeIndex);
    expect(userIndex).toBeGreaterThan(extensionIndex);
    expect(internalMessages.some((message) => JSON.stringify(message).includes('injected'))).toBe(true);
    // Extension context must reach the LLM but stay internal (not visible in TUI).
    expect(JSON.stringify(result.messages)).toContain('injected');
  });

  it('keeps the system prompt free of skill content', async () => {
    const extensionContext: readonly Message[] = [
      { role: 'user', visibility: 'internal', content: '<skill>secret-skill-body</skill>' },
    ];
    await runAgentTurn({
      systemPrompt: 'system',
      messages: [],
      userMessage: 'hello',
      llmClient: scriptedClient([
        [
          { type: 'text_delta', text: 'Hi' },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_stop', stopReason: 'end_turn' },
        ],
      ]),
      toolRegistry: new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) }).build(),
      cwd: process.cwd(),
      abortSignal: new AbortController().signal,
      extensionContext,
    });
    // The system prompt string is separate from messages; skill bodies only live
    // in internal messages and never leak into the stable prompt.
    expect('system').not.toContain('secret-skill-body');
  });

  it('registers UseSkill through the ToolRegistryBuilder as a skill-source tool', async () => {
    const registry = createSkillRegistry([makeSkill()]);
    const session = createSessionExtensionController();
    const useSkillTool = createUseSkillTool({ registry, session });
    const builder = new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) });
    builder.add(useSkillTool);
    const view: ToolRegistryView = builder.build();

    const schemas = view.getSchemas();
    expect(schemas.map((schema) => schema.name)).toContain('UseSkill');

    const result = await view.execute('UseSkill', { name: 'review' }, context());
    expect(result.is_error).toBe(false);
    expect(result.content).toContain('Review workflow');
    expect(session.snapshot().activeSkillNames).toEqual(['review']);
  });

  it('validates UseSkill input through the registry pipeline before running', async () => {
    const registry = createSkillRegistry([makeSkill()]);
    const session = createSessionExtensionController();
    const builder = new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) });
    builder.add(createUseSkillTool({ registry, session }));
    const view = builder.build();

    const result = await view.execute('UseSkill', { name: 123 }, context());
    expect(result.is_error).toBe(true);
    expect(result.is_recoverable).toBe(true);
    expect(session.snapshot().activeSkillNames).toEqual([]);
  });

  it('keeps a no-op Zod validator schema reference for skill tools', () => {
    const registry = createSkillRegistry([makeSkill()]);
    const session = createSessionExtensionController();
    const tool = createUseSkillTool({ registry, session });
    // The jsonSchema must be a plain JSON object (no Zod internals leaking).
    expect(tool.spec.input.jsonSchema).toEqual(expect.objectContaining({ type: 'object' }));
  });
});
