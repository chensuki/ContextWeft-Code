import path from 'node:path';

/** Resolves a user path against the session cwd and returns a normalized absolute path. */
export function resolveToolPath(cwd: string, value: string): string {
  return path.normalize(path.isAbsolute(value) ? value : path.resolve(cwd, value));
}
