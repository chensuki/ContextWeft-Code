import { createM1Runtime, resolveLogLevel } from './bootstrap.js';
import { createLogger } from './lib/logger.js';
import { renderApp } from './tui/index.js';

function start(): void {
  let logger = createLogger();
  try {
    logger = createLogger({ level: resolveLogLevel(process.env.LOG_LEVEL) });
    const runtime = createM1Runtime(process.env, logger);
    renderApp({
      llmClient: runtime.llmClient,
      toolRegistry: runtime.toolRegistry,
      systemPrompt: runtime.systemPrompt,
      cwd: process.cwd(),
    });
  } catch (error) {
    logger.error('ContextWeftCode failed to start', error);
    process.exitCode = 1;
  }
}

start();
