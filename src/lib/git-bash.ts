import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

/** Lists credible Git-for-Windows Bash executables without considering WSL. */
export function gitBashCandidates(env: NodeJS.ProcessEnv): readonly string[] {
  const candidates: string[] = [];
  const pathValue = env.PATH ?? env.Path ?? '';
  for (const rawEntry of pathValue.split(';')) {
    const entry = win32.normalize(rawEntry.trim().replace(/^"|"$/gu, ''));
    const lower = entry.toLowerCase();
    if (lower.endsWith('\\git\\cmd')) {
      candidates.push(win32.join(win32.dirname(entry), 'bin', 'bash.exe'));
    } else if (lower.endsWith('\\git\\bin')) {
      candidates.push(win32.join(entry, 'bash.exe'));
    }
  }
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)']]) {
    if (root !== undefined) candidates.push(win32.join(root, 'Git', 'bin', 'bash.exe'));
  }
  const unique = new Map(candidates.map((candidate) => [candidate.toLowerCase(), candidate]));
  return Object.freeze([...unique.values()]);
}

/** Resolves Git Bash or fails explicitly; cmd, PowerShell, and WSL are not fallbacks. */
export function resolveGitBashPath(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string {
  const found = gitBashCandidates(env).find(
    (candidate) => !candidate.toLowerCase().includes('\\system32\\') && exists(candidate),
  );
  if (found !== undefined) return found;
  throw new Error(
    'Git Bash is required on Windows; install Git for Windows and add Git\\cmd to PATH',
  );
}
