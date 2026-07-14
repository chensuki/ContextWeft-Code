import { z } from 'zod';
import { createZodValidator } from '../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../core/tool-registry/types.js';
import type { ToolResult } from '../core/types.js';
import { TOOL_RESULT_SCHEMA, toolFailure, toolSuccess } from './_utils.js';
import { resolveToolPath } from './path-utils.js';
import { atomicWrite } from './text-utils.js';

const INPUT_SCHEMA = z.object({ file_path: z.string().min(1), content: z.string() });
type WriteFileInput = z.infer<typeof INPUT_SCHEMA>;

async function runWriteFile(input: WriteFileInput, context: ToolContext): Promise<ToolResult> {
  const filePath = resolveToolPath(context.cwd, input.file_path);
  try {
    await atomicWrite(filePath, input.content);
    return toolSuccess(`Wrote ${filePath}`);
  } catch (error) {
    return toolFailure(error);
  }
}

export const writeFileTool: Tool = {
  spec: {
    name: 'WriteFile',
    description:
      'Writes a file, creating it if needed or replacing it. Parent directories are created automatically.',
    input: createZodValidator(INPUT_SCHEMA),
    outputSchema: TOOL_RESULT_SCHEMA,
    source: 'builtin',
  },
  run: (input, context) => runWriteFile(input as WriteFileInput, context),
};
