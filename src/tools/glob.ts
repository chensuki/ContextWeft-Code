import fastGlob from 'fast-glob';
import { z } from 'zod';
import { createZodValidator } from '../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../core/tool-registry/types.js';
import type { ToolResult } from '../core/types.js';
import { TOOL_RESULT_SCHEMA, toolFailure, toolSuccess, truncateResult } from './_utils.js';
import { resolveToolPath } from './path-utils.js';

const INPUT_SCHEMA = z.object({ pattern: z.string().min(1), cwd: z.string().optional() });
type GlobInput = z.infer<typeof INPUT_SCHEMA>;

async function runGlob(input: GlobInput, context: ToolContext): Promise<ToolResult> {
  try {
    const cwd = resolveToolPath(context.cwd, input.cwd ?? '.');
    const files = await fastGlob(input.pattern, {
      cwd,
      absolute: true,
      onlyFiles: true,
      dot: true,
      followSymbolicLinks: false,
    });
    return toolSuccess(
      truncateResult(
        files
          .map((file) => resolveToolPath(cwd, file))
          .sort()
          .join('\n'),
      ),
    );
  } catch (error) {
    return toolFailure(error);
  }
}

export const globTool: Tool = {
  spec: {
    name: 'Glob',
    description: 'Finds files matching a glob pattern and returns normalized absolute paths.',
    input: createZodValidator(INPUT_SCHEMA),
    outputSchema: TOOL_RESULT_SCHEMA,
    source: 'builtin',
  },
  run: (input, context) => runGlob(input as GlobInput, context),
};
