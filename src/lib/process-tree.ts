import { spawn } from 'node:child_process';

const TASKKILL_WAIT_MS = 250;

/** Injectable platform operations used to make process cleanup deterministic in tests. */
export interface ProcessTreeDependencies {
  readonly platform: NodeJS.Platform;
  runWindowsTaskkill(pid: number): Promise<void>;
  killProcessGroup(pid: number): void;
}

/** Runs taskkill and resolves only after the process itself exits. */
function runWindowsTaskkill(pid: number): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error === undefined) resolve();
        else reject(error);
      };
      const timeout = setTimeout(() => {
        child.kill();
        finish(new Error('taskkill timed out'));
      }, TASKKILL_WAIT_MS);
      child.once('error', () => finish(new Error('taskkill failed')));
      child.once('close', (code) => {
        finish(code === 0 ? undefined : new Error('taskkill failed'));
      });
    } catch (error) {
      reject(error);
    }
  });
}

const DEFAULT_DEPENDENCIES: ProcessTreeDependencies = {
  platform: process.platform,
  runWindowsTaskkill,
  killProcessGroup: (pid) => process.kill(-pid, 'SIGTERM'),
};

/** Terminates a detached process tree and waits for platform cleanup to settle. */
export async function terminateProcessTree(
  pid: number,
  fallbackKill?: () => boolean,
  dependencies: ProcessTreeDependencies = DEFAULT_DEPENDENCIES,
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (dependencies.platform === 'win32') {
      await dependencies.runWindowsTaskkill(pid);
      return;
    }
    dependencies.killProcessGroup(pid);
  } catch {
    try {
      fallbackKill?.();
    } catch {
      // Cleanup is best-effort; the process may already have exited.
    }
  }
}
