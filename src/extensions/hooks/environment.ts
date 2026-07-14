/**
 * Minimal, secret-free environment for Hook child processes (SPEC §11.5).
 *
 * Unlike the Bash tool — which copies the whole parent environment and only
 * strips credential-like names — Hooks inherit only the small set of system
 * variables required for a program to start (PATH, HOME/USERPROFILE,
 * TMP/TEMP and, on Windows, SystemRoot/ComSpec). Credential-like names are
 * additionally removed so a stray inherited variable can never leak.
 */
import process from 'node:process';

/** Variable names matching credential-like suffixes are never forwarded. */
const SENSITIVE_NAME_PATTERN = /(API_KEY|TOKEN|SECRET|PASSWORD)$/iu;

/**
 * Minimal system variable names a child needs to boot, per platform.
 *
 * On POSIX this is PATH/HOME and the standard temp variable; on Windows the
 * shell also needs SystemRoot/ComSpec to resolve `cmd.exe`. The list is
 * intentionally conservative: anything not enumerated here is dropped.
 */
const ALLOWED_ENV_NAMES: ReadonlySet<string> = new Set(
  process.platform === 'win32'
    ? [
        'PATH',
        'PATHEXT',
        'HOME',
        'USERPROFILE',
        'APPDATA',
        'LOCALAPPDATA',
        'TMP',
        'TEMP',
        'SystemRoot',
        'windir',
        'ComSpec',
        'OS',
      ]
    : ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'SHELL', 'LANG', 'LC_ALL'],
);

/**
 * Builds a fresh, secret-free environment for a Hook child process.
 *
 * The returned object is a new record (never a reference to `process.env`).
 * Each value is copied verbatim from the parent environment, so Hook programs
 * see real system paths but no LLM/MCP/secret variables. `process.env` is the
 * sole source — the function never reads `.env` files.
 *
 * @param env - The parent environment to filter (defaults to `process.env`).
 * @returns A new record safe to pass as `spawn({ env })`.
 */
export function buildHookEnvironment(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of ALLOWED_ENV_NAMES) {
    const value = env[name];
    if (value === undefined) continue;
    if (SENSITIVE_NAME_PATTERN.test(name)) continue;
    result[name] = value;
  }
  return result;
}
