import { describe, expect, it } from 'vitest';
import { ToolRegistryBuilder } from '../../src/core/tool-registry/index.js';
import { registerBuiltinTools } from '../../src/tools/index.js';

describe('registerBuiltinTools', () => {
  it('registers exactly the six M1 tools', () => {
    const builder = new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) });

    registerBuiltinTools(builder);
    const registry = builder.build();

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
