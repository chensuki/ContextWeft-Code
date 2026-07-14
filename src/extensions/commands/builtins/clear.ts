/**
 * Built-in `/clear` support (SPEC §8.2).
 *
 * `/clear` clears the in-memory conversation and active skills but keeps
 * configuration, MCP connections and the extension generation. It is rejected
 * while a turn is running (SPEC §8.3): the router surfaces the rejection as a
 * display effect so the user can cancel the active turn first.
 */

/** Message shown when `/clear` is invoked while a turn is running. */
export const CLEAR_RUNNING_MESSAGE =
  '/clear cannot run while a turn is active. Cancel the running turn first, then retry.';

/** Returns the display text for a blocked `/clear`. */
export function describeClearRunningError(): string {
  return CLEAR_RUNNING_MESSAGE;
}
