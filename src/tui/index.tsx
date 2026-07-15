import { type Instance, render } from 'ink';
import type { AppProps } from './app.js';
import { App } from './app.js';

/**
 * Starts the Ink terminal application.
 *
 * The returned {@link Instance} lets the CLI entry point await natural exit and
 * unmount on SIGINT, after which it runs the single `runtime.close()` path.
 */
export function renderApp(props: AppProps): Instance {
  return render(<App {...props} />);
}
