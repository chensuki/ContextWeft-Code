import { describe, expect, it } from 'vitest';
import { buildRuntimeContext, buildSystemPrompt } from '../../../src/core/prompt/index.js';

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
});
