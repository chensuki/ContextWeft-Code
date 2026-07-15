/**
 * Demo lifecycle Hook fixture for the M2 combined e2e (SPEC §11.3; TASKS.md
 * Task 17).
 *
 * Invoked as: `node audit.mjs <mode>` where `<mode>` selects the response. It
 * reads a single JSON event from stdin (mirroring the runtime protocol) and
 * responds via the documented exit-code + stdout JSON contract.
 *
 * Supported modes:
 *   - allow (default): exit 0, no stdout (PreToolUse/PostToolUse pass through).
 *   - allow-context   : exit 0, stdout `{"context":"audited"}`.
 *   - block           : exit 2, stdout `{"reason":"blocked by audit hook"}`.
 *
 * The script is dependency-free ESM so it runs deterministically on the
 * runner's default 5s budget across platforms. It never echoes credential-like
 * environment variables: the event payload is the only data it touches.
 */
import { readSync } from 'node:fs';
import { Buffer } from 'node:buffer';

const mode = process.argv[2] ?? 'allow';

/** Reads all of stdin synchronously into a UTF-8 string. */
function readStdinSync() {
  const chunks = [];
  while (true) {
    const chunk = Buffer.alloc(65536);
    let bytes;
    try {
      bytes = readSync(0, chunk, 0, 65536, null);
    } catch {
      break;
    }
    if (bytes === 0) break;
    chunks.push(chunk.subarray(0, bytes));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function writeJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

// Drain stdin so the runtime's write completes cleanly even when we ignore it.
readStdinSync();

switch (mode) {
  case 'allow':
    process.exit(0);
    break;
  case 'allow-context':
    writeJson({ context: 'audited' });
    process.exit(0);
    break;
  case 'block':
    writeJson({ reason: 'blocked by audit hook' });
    process.exit(2);
    break;
  default:
    process.exit(1);
    break;
}
