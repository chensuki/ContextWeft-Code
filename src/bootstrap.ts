import { buildSystemPrompt } from './core/prompt/index.js';
import { ToolRegistry } from './core/tool-registry/index.js';
import type { Logger, LogLevel } from './lib/logger.js';
import { createLogger } from './lib/logger.js';
import { loadLlmConfig } from './llm/config.js';
import { ConfigError } from './llm/errors.js';
import { createLlmClient } from './llm/factory.js';
import type { LlmClient, LlmConfig } from './llm/types.js';
import { createPermissionChecker } from './permissions/index.js';
import { BUILTIN_TOOLS, registerBuiltinTools } from './tools/index.js';

export interface M1Runtime {
  readonly config: LlmConfig;
  readonly llmClient: LlmClient;
  readonly toolRegistry: ToolRegistry;
  readonly systemPrompt: string;
}

/** Validates the optional process log level. */
export function resolveLogLevel(value: string | undefined): LogLevel {
  const normalized = value?.trim().toLowerCase() || 'info';
  if (
    normalized === 'debug' ||
    normalized === 'info' ||
    normalized === 'warn' ||
    normalized === 'error'
  ) {
    return normalized;
  }
  throw new ConfigError('LOG_LEVEL must be debug, info, warn, or error');
}

/** Creates exactly one selected LLM client and the complete M1 tool boundary. */
export function createM1Runtime(
  env: NodeJS.ProcessEnv = process.env,
  logger: Logger = createLogger({ level: resolveLogLevel(env.LOG_LEVEL) }),
): M1Runtime {
  const config = loadLlmConfig(env);
  const toolNames = BUILTIN_TOOLS.map((tool) => tool.spec.name);
  const toolRegistry = new ToolRegistry({ checkPermission: createPermissionChecker(toolNames) });
  registerBuiltinTools(toolRegistry);
  return {
    config,
    llmClient: createLlmClient(config, logger),
    toolRegistry,
    systemPrompt: buildSystemPrompt(),
  };
}
