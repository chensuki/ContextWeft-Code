import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { createZodValidator } from '../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../core/tool-registry/types.js';
import type { ToolResult } from '../core/types.js';
import {
  TOOL_RESULT_SCHEMA,
  ToolOperationError,
  toolFailure,
  toolSuccess,
  truncateResult,
} from './_utils.js';
import { resolveToolPath } from './path-utils.js';
import { readTextFile } from './text-utils.js';

const MAX_UNBOUNDED_FILE_BYTES = 50 * 1024;
const INPUT_SCHEMA = z.object({
  file_path: z.string().min(1),
  offset: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
});
type ReadFileInput = z.infer<typeof INPUT_SCHEMA>;

async function runReadFile(input: ReadFileInput, context: ToolContext): Promise<ToolResult> {
  try {
    const filePath = resolveToolPath(context.cwd, input.file_path);
    const info = await stat(filePath);
    if (info.size > MAX_UNBOUNDED_FILE_BYTES && input.limit === undefined) {
      throw new ToolOperationError('File exceeds 50KB; provide offset and limit', true);
    }
    const file = await readTextFile(filePath);
    const lines = file.text.split(/\r?\n/);
    const start = (input.offset ?? 1) - 1;
    const selected = lines.slice(
      start,
      input.limit === undefined ? undefined : start + input.limit,
    );
    return toolSuccess(truncateResult(selected.join(file.eol)));
  } catch (error) {
    return toolFailure(error);
  }
}

export const readFileTool: Tool = {
  spec: {
    name: 'ReadFile',
    description: 'Reads a file from the local filesystem. For large files, use offset and limit.',
    input: createZodValidator(INPUT_SCHEMA),
    outputSchema: TOOL_RESULT_SCHEMA,
    source: 'builtin',
  },
  run: (input, context) => runReadFile(input as ReadFileInput, context),
};
