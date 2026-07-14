import { type Instance, render } from 'ink';
import type { AppProps } from './app.js';
import { App } from './app.js';

/** Starts the Ink terminal application. */
export function renderApp(props: AppProps): Instance {
  return render(<App {...props} />);
}
