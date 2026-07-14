import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { createZodValidator } from '../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../core/tool-registry/types.js';
import type { ToolResult } from '../core/types.js';
import { TOOL_RESULT_SCHEMA, ToolOperationError, toolFailure, toolSuccess } from './_utils.js';
import { resolveToolPath } from './path-utils.js';
import { atomicWrite, encodeText, readTextFile } from './text-utils.js';

const INPUT_SCHEMA = z.object({
  file_path: z.string().min(1),
  old_string: z.string().min(1),
  new_string: z.string(),
});
type EditFileInput = z.infer<typeof INPUT_SCHEMA>;

function replaceUnique(text: string, oldString: string, newString: string): string {
  const first = text.indexOf(oldString);
  if (first < 0) throw new ToolOperationError('old_string was not found', true);
  if (text.indexOf(oldString, first + oldString.length) >= 0) {
    throw new ToolOperationError('old_string must appear exactly once', true);
  }
  return `${text.slice(0, first)}${newString}${text.slice(first + oldString.length)}`;
}

async function runEditFile(input: EditFileInput, context: ToolContext): Promise<ToolResult> {
  const filePath = resolveToolPath(context.cwd, input.file_path);
  try {
    const original = await readTextFile(filePath);
    const normalizedNew = input.new_string.replace(/\r\n|\r|\n/g, original.eol);
    const edited = replaceUnique(original.text, input.old_string, normalizedNew);
    const current = await readFile(filePath);
    if (!current.equals(original.raw)) {
      throw new ToolOperationError('File changed before edit could be committed', true);
    }
    await atomicWrite(filePath, encodeText(edited, original.hadBom));
    return toolSuccess(`Edited ${filePath}`);
  } catch (error) {
    return toolFailure(error);
  }
}

export const editFileTool: Tool = {
  spec: {
    name: 'EditFile',
    description: 'Replaces one exact, unique string in a file while preserving text format.',
    input: createZodValidator(INPUT_SCHEMA),
    outputSchema: TOOL_RESULT_SCHEMA,
    source: 'builtin',
  },
  run: (input, context) => runEditFile(input as EditFileInput, context),
};
