import type { ToolRegistryBuilder } from '../core/tool-registry/index.js';
import { bashTool } from './bash.js';
import { editFileTool } from './edit-file.js';
import { globTool } from './glob.js';
import { grepTool } from './grep.js';
import { readFileTool } from './read-file.js';
import { writeFileTool } from './write-file.js';

export const BUILTIN_TOOLS = [
  readFileTool,
  writeFileTool,
  editFileTool,
  bashTool,
  globTool,
  grepTool,
] as const;

/** Registers the six M1 tools in their stable presentation order. */
export function registerBuiltinTools(builder: ToolRegistryBuilder): void {
  for (const tool of BUILTIN_TOOLS) builder.add(tool);
}

export { bashTool, editFileTool, globTool, grepTool, readFileTool, writeFileTool };
