import type { Instance } from 'ink';
import { createRuntime, resolveLogLevel, type Runtime } from './bootstrap.js';
import { createLogger } from './lib/logger.js';
import { createExtensionProjection } from './tui/extension-projection.js';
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
    const activeRuntime = await createRuntime({ logger });
    runtime = activeRuntime;
    const instance = renderApp({
      llmClient: activeRuntime.llmClient,
      toolRegistry: activeRuntime.extensions.currentGeneration.tools,
      systemPrompt: activeRuntime.systemPrompt,
      cwd: process.cwd(),
      extensions: { runtime: activeRuntime.extensions },
      extensionProjection: () =>
        createExtensionProjection(activeRuntime.extensions, activeRuntime.session),
      sessionController: activeRuntime.session,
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
