# M2 Audit Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Correct the M2 production runtime, Hook security boundaries, generation cleanup, MCP
filter behavior, and acceptance gates identified by the independent audit.

**Architecture:** Preserve the existing immutable generation and ToolRegistry boundaries. Add only
the state and contracts required by the current M2 SPEC: session Hook context is separate from Skill
state, Hook payload/context redaction happens at the boundary, and production MCP snapshots carry
real ownership identities rather than test-only placeholders.

**Tech Stack:** TypeScript 5+, Node.js 20+, Vitest, Zod/AJV, Anthropic protocol, MCP SDK v1.

---

### Task 1: Secure Hook stdin, context, and bounded output

**Files:**
- Modify: `src/core/tool-registry/builder.ts`
- Modify: `src/extensions/hooks/runner.ts`
- Test: `tests/core/tool-registry/hooks.test.ts`
- Test: `tests/extensions/hooks/runner.test.ts`
- Modify: `tests/fixtures/hooks/hook-runner.mjs`

- [x] **Step 1: Write failing boundary tests**

Add tests that pass `{ apiKey: 'secret', nested: { token: 'secret' } }` through a Hook and assert the
child receives `[REDACTED]`; return `token=secret` as Hook context and assert the ToolResult contains
`token=[REDACTED]`. Add stdout and stderr fixtures exceeding 64KiB and assert both terminate with an
`invalid-output` Hook error rather than hanging.

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm test tests/core/tool-registry/hooks.test.ts tests/extensions/hooks/runner.test.ts`

Expected: raw input/context assertions fail and output-limit fixtures do not return the required
`invalid-output` result.

- [x] **Step 3: Implement boundary redaction and streaming limits**

Use `redactSensitive` when creating the immutable Hook payload and when folding Hook context into a
ToolResult. Track stdout/stderr byte counts while consuming both streams; once either exceeds
`MAX_HOOK_OUTPUT_BYTES`, set an output-limit flag, terminate the child tree, and map close to a
generic `invalid-output` error without preserving output bytes beyond the limit.

- [x] **Step 4: Run focused tests and verify GREEN**

Run: `pnpm test tests/core/tool-registry/hooks.test.ts tests/extensions/hooks/runner.test.ts`

Expected: all Hook boundary tests pass.

### Task 2: Persist SessionStart Hook context independently of Skills

**Files:**
- Modify: `src/extensions/skills/session-state.ts`
- Modify: `src/core/prompt/composer.ts`
- Modify: `src/bootstrap.ts`
- Test: `tests/extensions/skills/session-state.test.ts`
- Test: `tests/core/prompt/composer.test.ts`
- Test: `tests/bootstrap.test.ts`

- [x] **Step 1: Write failing lifecycle tests**

Add a session state field `hookContext` in the expected API. Assert SessionStart context is redacted,
stored once, survives reload, and appears as an internal untrusted message even when no Skills are
available. Assert SessionEnd context is not persisted.

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm test tests/bootstrap.test.ts tests/core/prompt/composer.test.ts tests/extensions/skills/session-state.test.ts`

Expected: the state field and SessionStart projection do not yet exist.

- [x] **Step 3: Implement the minimal state transition**

Extend `SessionExtensionState` with a separately frozen `hookContext: readonly string[]`; add a pure
`appendSessionHookContext` transition with the same 256KiB session context ceiling. Store the
redacted SessionStart result in `RuntimeImpl.start()` through the existing session controller and
compose it into an internal untrusted `<session_hook_context>` message.

- [x] **Step 4: Run focused tests and verify GREEN**

Run the same focused command and expect all tests to pass.

### Task 3: Make MCP filter errors fail candidates and implement production client identity

**Files:**
- Modify: `src/extensions/mcp/manager.ts`
- Modify: `src/extensions/types.ts`
- Modify: `src/extensions/runtime.ts`
- Modify: `src/bootstrap.ts`
- Test: `tests/extensions/mcp/manager.test.ts`
- Test: `tests/extensions/runtime.test.ts`
- Test: `tests/bootstrap.test.ts`

- [x] **Step 1: Write failing production-path tests**

Assert an unknown allow/deny entry rejects `createMcpManager`. Add a disk-generation seam test that
loads twice with unchanged resolved MCP configuration and proves the same manager identity is reused
and closed once; change an expanded credential and prove a new identity is created without exposing
the credential.

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm test tests/extensions/mcp/manager.test.ts tests/extensions/runtime.test.ts tests/bootstrap.test.ts`

Expected: manager isolation swallows filter errors and production snapshots expose empty identities.

- [x] **Step 3: Implement ownership as explicit identity**

Rethrow `McpToolFilterError` after closing the failing client while continuing to isolate transport
connect/list failures. Replace empty production IDs with opaque manager identity tokens. The disk
source retains reusable server clients keyed by a SHA-256 fingerprint of canonical resolved config;
fingerprints never contain reversible credential text. Ensure rejected/superseded/active managers
have exactly one owner and close exactly once.

- [x] **Step 4: Run focused tests and verify GREEN**

Run the same focused command and expect all tests to pass.

### Task 4: Enforce the 30-second generation drain budget

**Files:**
- Modify: `src/extensions/runtime.ts`
- Test: `tests/extensions/runtime.test.ts`

- [x] **Step 1: Write a failing fake-timer test**

Acquire a Turn lease, reload to create a pending generation, advance 30 seconds without releasing
the lease, and assert the old manager is closed and the pending generation activates. Assert a later
lease release is idempotent and cannot close the new manager.

- [x] **Step 2: Run test and verify RED**

Run: `pnpm test tests/extensions/runtime.test.ts`

Expected: pending generation remains pending forever.

- [x] **Step 3: Implement a cancellable drain timer**

Arm one timer when the first pending generation is stored. On expiry, close the old generation,
resolve its drain state, activate the latest pending generation, and make stale lease releases safe.
Cancel the timer on normal release, pending replacement cleanup, and runtime close.

- [x] **Step 4: Run focused tests and verify GREEN**

Run: `pnpm test tests/extensions/runtime.test.ts`

Expected: normal release and forced drain tests pass without open handles.

### Task 5: Make performance acceptance executable

**Files:**
- Modify: `tests/performance/extensions.ts`
- Modify: `tests/performance/extensions.test.ts`

- [x] **Step 1: Write a failing pure budget-evaluation test**

Export a pure `findBudgetBreaches(report)` helper and assert a Hook P95 of 101ms returns a breach
while values at the thresholds return none.

- [x] **Step 2: Run test and verify RED**

Run: `pnpm test tests/performance/extensions.test.ts`

Expected: helper is missing.

- [x] **Step 3: Implement a real failing CLI gate**

Use the helper in `main()` and set `process.exitCode = 1` when any breach exists. Keep the report
offline and avoid changing the locked SPEC budgets.

- [x] **Step 4: Run unit test and performance command**

Run: `pnpm test tests/performance/extensions.test.ts`

Run: `pnpm performance:extensions`

Expected: unit tests pass; the CLI truthfully returns non-zero if the host exceeds a budget.

### Task 6: Synchronize acceptance documentation

**Files:**
- Modify: `docs/M2/TASKS.md`
- Modify: `docs/M2/CHECKLIST.md`
- Modify: `docs/M2/HANDOFF.md`
- Modify: `AGENTS.md`
- Modify: `CLAUDE.md`

- [x] **Step 1: Update only evidence-backed status**

Track the handoff file, correct HEAD/status language, record the fixed semantics, and leave J.1/J.3
and acceptance signatures incomplete until real CI evidence exists. Do not claim M2 fully accepted
while those items remain open.

- [x] **Step 2: Validate documentation consistency**

Run: `git diff --check`

Expected: exit 0 and AGENTS/CLAUDE remain synchronized for shared project rules.

### Task 7: Full verification

**Files:**
- Verify all changed source, tests, and documentation.

- [x] **Step 1: Run complete local gates**

Run: `pnpm typecheck`

Run: `pnpm lint`

Run: `pnpm test`

Run: `pnpm test:coverage`

Run: `pnpm performance:local`

Run: `pnpm performance:extensions`

Run: `git diff --check`

Expected: every command exits 0. If the performance command reports a genuine host breach, report
the remaining blocker rather than weakening the threshold.
