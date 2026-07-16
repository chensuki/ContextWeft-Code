import { describe, expect, it } from 'vitest';
import { gitBashCandidates, resolveGitBashPath } from '../../src/lib/git-bash.js';

describe('Git Bash resolution on Windows', () => {
  it('derives Git Bash from Git cmd and bin PATH entries', () => {
    const candidates = gitBashCandidates({
      PATH: 'C:\\Tools\\Git\\cmd;D:\\Portable\\Git\\bin',
      ProgramFiles: 'C:\\Program Files',
    });

    expect(candidates).toContain('C:\\Tools\\Git\\bin\\bash.exe');
    expect(candidates).toContain('D:\\Portable\\Git\\bin\\bash.exe');
  });

  it('never selects the System32 WSL launcher', () => {
    const selected = resolveGitBashPath(
      {
        PATH: 'C:\\Windows\\System32;C:\\Tools\\Git\\cmd',
        ProgramFiles: 'C:\\Program Files',
      },
      (path) => path === 'C:\\Tools\\Git\\bin\\bash.exe',
    );

    expect(selected).toBe('C:\\Tools\\Git\\bin\\bash.exe');
    expect(selected.toLowerCase()).not.toContain('system32');
  });

  it('fails clearly instead of falling back to cmd, PowerShell, or WSL', () => {
    expect(() => resolveGitBashPath({ PATH: 'C:\\Windows\\System32' }, () => false)).toThrow(
      'Git Bash is required',
    );
  });
});
