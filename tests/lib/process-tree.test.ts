import { describe, expect, it, vi } from 'vitest';
import { terminateProcessTree } from '../../src/lib/process-tree.js';

describe('terminateProcessTree', () => {
  it('waits for Windows taskkill to finish before resolving', async () => {
    let finishTaskkill: (() => void) | undefined;
    const runWindowsTaskkill = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishTaskkill = resolve;
        }),
    );
    let settled = false;
    const termination = terminateProcessTree(42, undefined, {
      platform: 'win32',
      runWindowsTaskkill,
      killProcessGroup: vi.fn(),
    }).then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(runWindowsTaskkill).toHaveBeenCalledWith(42);
    expect(settled).toBe(false);
    finishTaskkill?.();
    await termination;
    expect(settled).toBe(true);
  });

  it('uses the fallback kill when Windows taskkill fails', async () => {
    const fallbackKill = vi.fn();
    await terminateProcessTree(42, fallbackKill, {
      platform: 'win32',
      runWindowsTaskkill: () => Promise.reject(new Error('missing taskkill')),
      killProcessGroup: vi.fn(),
    });

    expect(fallbackKill).toHaveBeenCalledOnce();
  });

  it('keeps cleanup best-effort when the fallback kill also fails', async () => {
    await expect(
      terminateProcessTree(
        42,
        () => {
          throw new Error('process already exited');
        },
        {
          platform: 'win32',
          runWindowsTaskkill: () => Promise.reject(new Error('missing taskkill')),
          killProcessGroup: vi.fn(),
        },
      ),
    ).resolves.toBeUndefined();
  });
});
