/**
 * Test fixture Hook program (SPEC §11.3 protocol).
 *
 * Invoked as: `node hook-runner.mjs <mode>` where `<mode>` selects the Hook's
 * response. It reads a single JSON event from stdin (mirroring the runtime
 * protocol) and responds via the documented exit-code + stdout JSON contract.
 *
 * Supported modes:
 *   - allow          : exit 0, no stdout.
 *   - allow-context  : exit 0, stdout `{"context":"from-fixture"}`.
 *   - block          : exit 2, stdout `{"reason":"blocked by fixture"}`.
 *   - invalid-json   : exit 0 with non-JSON stdout (triggers error).
 *   - exit-1         : exit 1 with no stdout (generic error).
 *   - secret         : exit 0, prints whether credential-like env vars are
 *                      visible so the test can assert sanitization.
 *   - timeout        : never exits; the runner must terminate it.
 *   - echo-stdin     : exit 0, echoes the parsed `event` field back as context
 *                      so the test can inspect the redacted payload.
 *   - oversized-stdout/stderr: writes more than the protocol output limit.
 *
 * The fixture is dependency-free ESM so it runs deterministically on the
 * runner's default 5s budget across platforms.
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

function parseEvent() {
  try {
    return JSON.parse(readStdinSync());
  } catch {
    return { raw: '<unparseable>' };
  }
}

function writeJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const event = parseEvent();

switch (mode) {
  case 'allow':
    process.exit(0);
    break;
  case 'allow-context':
    writeJson({ context: 'from-fixture' });
    process.exit(0);
    break;
  case 'block':
    writeJson({ reason: 'blocked by fixture' });
    process.exit(2);
    break;
  case 'invalid-json':
    process.stdout.write('this is not json {');
    process.exit(0);
    break;
  case 'exit-1':
    process.exit(1);
    break;
  case 'secret': {
    // Report which credential-like variables survived env sanitization.
    // The test asserts none of these are visible to the child.
    const leaked = ['LLM_API_KEY', 'MCP_TOKEN', 'MY_SECRET', 'DB_PASSWORD'].filter(
      (name) => process.env[name] !== undefined,
    );
    writeJson({
      context: leaked.length === 0 ? 'env-clean' : `leaked:${leaked.join(',')}`,
    });
    process.exit(0);
    break;
  }
  case 'echo-stdin':
    writeJson({
      context: `event=${String(event?.event ?? 'unknown')};apiKey=${String(event?.input?.apiKey ?? 'missing')}`,
    });
    process.exit(0);
    break;
  case 'oversized-stdout':
    process.stdout.write('x'.repeat(64 * 1024 + 1));
    process.exit(0);
    break;
  case 'oversized-stderr':
    process.stderr.write('x'.repeat(64 * 1024 + 1));
    writeJson({ context: 'must-not-be-accepted' });
    process.exit(0);
    break;
  case 'timeout':
    // Intentionally hang until the runner terminates us. The interval keeps
    // the event loop alive so process termination is observable.
    setInterval(() => {}, 1000);
    break;
  default:
    process.exit(1);
    break;
}
