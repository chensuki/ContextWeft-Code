import { describe, expect, it } from 'vitest';
import { ToolRegistry } from '../../src/core/tool-registry/index.js';
import { registerBuiltinTools } from '../../src/tools/index.js';

describe('registerBuiltinTools', () => {
  it('registers exactly the six M1 tools', () => {
    const registry = new ToolRegistry({ checkPermission: () => ({ allowed: true }) });

    registerBuiltinTools(registry);

    expect(registry.getSchemas().map((schema) => schema.name)).toEqual([
      'ReadFile',
      'WriteFile',
      'EditFile',
      'Bash',
      'Glob',
      'Grep',
    ]);
  });
});
