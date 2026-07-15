import type { Instance } from 'ink';
import { createRuntime, resolveLogLevel, type Runtime } from './bootstrap.js';
import { createLogger } from './lib/logger.js';
import { renderApp } from './tui/index.js';

/**
 * Boots the CLI: assembles the runtime, renders the TUI, and guarantees a
 * single {@link Runtime.close} on normal exit, SIGINT, or a post-init failure.
 *
 * `process.exit` is deliberately never called: the close path runs in a
 * `finally` block so the SessionEnd hook, MCP clients and watcher always tear
 * down (SPEC §5.1, §11.5).
 */
async function start(): Promise<void> {
  let logger = createLogger();
  let runtime: Runtime | undefined;
  const inkRef: { instance: Instance | undefined } = { instance: undefined };

  // SIGINT during startup (before the TUI owns raw mode) unmounts the eventual
  // instance so waitUntilExit resolves; the finally block then runs close().
  const sigintHandler = (): void => {
    process.exitCode = 130;
    inkRef.instance?.unmount();
  };
  process.on('SIGINT', sigintHandler);

  try {
    logger = createLogger({ level: resolveLogLevel(process.env.LOG_LEVEL) });
    runtime = await createRuntime({ logger });
    const instance = renderApp({
      llmClient: runtime.llmClient,
      toolRegistry: runtime.extensions.currentGeneration.tools,
      systemPrompt: runtime.systemPrompt,
      cwd: process.cwd(),
      extensions: { runtime: runtime.extensions },
    });
    inkRef.instance = instance;
    await instance.waitUntilExit();
  } catch (error) {
    logger.error('ContextWeftCode failed to start', error);
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', sigintHandler);
    inkRef.instance?.unmount();
    if (runtime !== undefined) {
      try {
        await runtime.close();
      } catch (error) {
        logger.error('ContextWeftCode failed to close cleanly', error);
      }
    }
  }
}

void start();
