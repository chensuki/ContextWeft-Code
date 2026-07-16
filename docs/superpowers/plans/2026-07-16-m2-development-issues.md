# M2 Development Issues Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Audit `m2开发问题.md` against the current M2 specification and repair only reproducible defects or explicit specification violations, without implementing speculative extensions.

**Architecture:** Preserve the existing generation, ToolRegistry, and TUI boundaries. Complete missing data and cancellation propagation at those boundaries, make generation activation the only point that mutates session state, and expose a redacted observable runtime snapshot for the TUI. Reuse one process-tree termination helper for Bash, Hook, and MCP cleanup.

**Tech Stack:** TypeScript 5+/Node.js 20+, React/Ink, Vitest, Zod/AJV, Anthropic Messages, MCP SDK v1.

---

### Task 1: Record the evidence-based audit

**Files:**
- Create: `docs/M2/DEVELOPMENT-ISSUES-AUDIT.md`

- [x] **Step 1: Classify every issue ID**

Create a table with `ID`, `status`, `reason`, and `repair task`. Use only these statuses:
`confirmed`, `duplicate`, `already-fixed`, `by-design`, `enhancement`, `workspace-only`, and
`decision-required`. Group duplicate IDs under their root item instead of claiming 89 independent bugs.

- [x] **Step 2: Record the confirmed repair batch**

The batch must include these root groups:

```text
001                         production Slash Command/session projection wiring
004/086                     MCP original/local tool-name mapping
005/038/052                 defense-in-depth status error redaction
006/013/016/045/060/083     observable reload status, error, notices
007/020                     reconcile Skill state only on activation
010/011/028                 Turn and SessionEnd AbortSignal propagation
029/066                     deterministic process-tree termination
025/026                     real Bash semantics on Windows via Git for Windows
040/044                     empty assistant response and invalid maxSteps
068                         resource-link description metadata
088                         stream-ordered TUI text/tool rendering
```

M2-DEV-039 was initially `decision-required`; after the user selected the recommended policy, Task 19
in `docs/M2/TASKS.md` implemented the 120-second raw-event idle timeout. Mark M2-DEV-089 as satisfied
by a deterministic render-order regression test rather than copying an environment-specific PNG.

- [x] **Step 3: Verify the audit contains all IDs**

Run a PowerShell comparison between headings in the source report and IDs in the audit.

Expected: no missing `M2-DEV-001` through `M2-DEV-089` headings that exist in the source report.

### Task 2: Make generation activation atomic and observable

**Files:**
- Modify: `src/extensions/types.ts`
- Modify: `src/extensions/runtime.ts`
- Modify: `tests/extensions/runtime.test.ts`

- [x] **Step 1: Write failing runtime tests**

Add tests proving:

```ts
it('does not reconcile session skills until a pending generation activates', async () => {
  const lease = runtime.beginTurn();
  await runtime.reload('manual');
  expect(session.snapshot().activeSkillNames).toEqual(['review']);
  await lease.release();
  expect(session.snapshot().activeSkillNames).toEqual([]);
});

it('publishes redacted reload errors and activation notices', async () => {
  const revisions: number[] = [];
  const unsubscribe = runtime.subscribe(() => revisions.push(runtime.status.revision));
  await expect(runtime.reload('manual')).rejects.toThrow();
  expect(runtime.status.lastReloadError).not.toContain('secret-value');
  expect(revisions).not.toEqual([]);
  unsubscribe();
});
```

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm exec vitest run tests/extensions/runtime.test.ts`

Expected: FAIL because reconciliation occurs before activation and observable status does not exist.

- [x] **Step 3: Add the minimal observable status contract**

Add to `ExtensionRuntime`:

```ts
export interface ExtensionRuntimeStatus {
  readonly revision: number;
  readonly notices: readonly string[];
  readonly lastReloadError?: string;
}

readonly status: ExtensionRuntimeStatus;
subscribe(listener: () => void): () => void;
```

Store listeners in the runtime. On reload failure, redact and publish `lastReloadError`. On successful
activation, reconcile the active Skill state, publish the resulting notices, and clear the error.
Pending candidate creation must not call `SessionExtensionStateController.replace`.

- [x] **Step 4: Centralize pending activation**

Use one private method for normal lease release and forced drain:

```ts
async #activatePending(old: GenerationHolder, pending: GenerationHolder): Promise<void> {
  const notices = this.#reconcileSkills(pending.generation);
  this.#active = pending;
  this.#pending = undefined;
  this.#publish({ notices });
  if (old.mcp !== pending.mcp) await this.#closeHolder(old);
}
```

- [x] **Step 5: Run focused tests and verify GREEN**

Run: `pnpm exec vitest run tests/extensions/runtime.test.ts tests/extensions/skills/session-state.test.ts`

Expected: PASS.

### Task 3: Wire the production TUI projection

**Files:**
- Create: `src/tui/extension-projection.ts`
- Modify: `src/bootstrap.ts`
- Modify: `src/index.ts`
- Modify: `src/tui/app.tsx`
- Modify: `src/tui/hooks/useExtensions.ts`
- Modify: `src/extensions/commands/types.ts`
- Modify: `src/extensions/commands/registry.ts`
- Test: `tests/bootstrap.test.ts`
- Test: `tests/tui/commands.test.tsx`

- [x] **Step 1: Write failing production-wiring tests**

Test that the runtime returned by `createRuntime` exposes the same session controller used by
`UseSkill`, and that a projection built from it routes `/mcp reload` without calling the LLM submit
handler. Test that a runtime subscription revision causes the status projection to refresh.

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm exec vitest run tests/bootstrap.test.ts tests/tui/commands.test.tsx`

Expected: FAIL because production drops the session controller and `src/index.ts` passes no projection.

- [x] **Step 3: Preserve Markdown Command bodies in the registry view**

Extend `CommandRegistryView` with:

```ts
markdownCommands(): ReadonlyMap<string, LoadedMarkdownCommand>;
```

Return an immutable copied map from `createCommandRegistry`; do not expose the mutable builder map.

- [x] **Step 4: Add a display-safe projection factory**

Implement `createExtensionProjection(runtime, session)` so every call reads
`runtime.currentGeneration` and `session.snapshot()`. It must expose command, Skill, Hook, and MCP
summaries only; no Skill body may enter `serverSummaries` or status props.

- [x] **Step 5: Expose and wire the production session controller**

Add `readonly session: SessionExtensionController` to `Runtime`. Return the controller created by
`buildExtensionRuntime`, then pass both these props in `src/index.ts`:

```ts
extensionProjection: () => createExtensionProjection(runtime.extensions, runtime.session),
sessionController: runtime.session,
```

- [x] **Step 6: Subscribe the App to runtime revisions**

Use `useSyncExternalStore` against `ExtensionRuntime.subscribe` and `status.revision`. Resolve a
projection factory after the subscription snapshot so watcher and manual reloads re-render status.
Pass `runtime.status.notices` and `lastReloadError` through the display-safe projection.

- [x] **Step 7: Run focused tests and verify GREEN**

Run: `pnpm exec vitest run tests/bootstrap.test.ts tests/tui/commands.test.tsx tests/tui/components.test.tsx`

Expected: PASS and slash input never falls through when production extensions are enabled.

### Task 4: Propagate cancellation and terminate process trees deterministically

**Files:**
- Create: `src/lib/process-tree.ts`
- Modify: `src/tools/bash.ts`
- Modify: `src/extensions/hooks/runner.ts`
- Modify: `src/extensions/mcp/transports.ts`
- Modify: `src/extensions/mcp/manager.ts`
- Modify: `src/core/tool-registry/types.ts`
- Modify: `src/bootstrap.ts`
- Test: `tests/tools/bash.test.ts`
- Test: `tests/extensions/hooks/runner.test.ts`
- Test: `tests/core/tool-registry/hooks.test.ts`
- Test: `tests/bootstrap.test.ts`

- [x] **Step 1: Add failing cancellation tests**

Add a bootstrap adapter test asserting the third `toolAbortSignal` reaches the extension Hook runner.
Add a SessionEnd test whose runner exits only when its signal aborts. Strengthen Bash/Hook marker tests
to await the public operation result before checking that the delayed child cannot write.

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm exec vitest run tests/tools/bash.test.ts tests/extensions/hooks/runner.test.ts tests/bootstrap.test.ts`

Expected: FAIL because bootstrap drops the tool signal, SessionEnd only races an outer promise, and
Windows `taskkill` is fire-and-forget.

- [x] **Step 3: Implement one asynchronous process-tree helper**

```ts
export async function terminateProcessTree(
  pid: number,
  fallback?: () => boolean,
): Promise<void> {
  if (process.platform === 'win32') {
    await runTaskkill(pid).catch(() => fallback?.());
    return;
  }
  try { process.kill(-pid, 'SIGTERM'); } catch { fallback?.(); }
}
```

`runTaskkill` must settle only after the helper exits. Bash and Hook pass their child PID plus
`child.kill` as fallback, and their close handlers must await the stored termination promise before
resolving. MCP manager already owns only a PID, so it calls the same helper without a fallback and
awaits cleanup.

- [x] **Step 4: Forward the tool signal through the adapter**

Change `adaptHookRunner` to accept and forward the optional third signal:

```ts
(event, payload, toolAbortSignal) =>
  runner.runEvent(event, payload, toolAbortSignal).then(toCoreHookResult)
```

- [x] **Step 5: Abort SessionEnd at the real runner boundary**

Add an AbortSignal parameter to `SessionHookRunner`. `RuntimeImpl.#runSessionEnd` creates a controller,
aborts it at the configured limit, and passes the signal into `runEvent`; remove the outer-only
`withTimeout` race.

- [x] **Step 6: Run focused tests repeatedly and verify GREEN**

Run the focused command from Step 2, then run `tests/tools/bash.test.ts` ten times.

Expected: every run PASS and no marker file appears after cancellation.

### Task 5: Give the Bash tool real Bash semantics on Windows

**Files:**
- Modify: `src/tools/bash.ts`
- Modify: `tests/tools/bash.test.ts`
- Modify: `README.md`

- [x] **Step 1: Write resolver tests**

Test a pure resolver with Windows PATH entries ending in `Git\\cmd` and `Git\\bin`; it must choose
the sibling `bin\\bash.exe`, ignore `System32\\bash.exe` (WSL launcher), and return no executable when
Git Bash is absent. Unix must return `bash`.

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm exec vitest run tests/tools/bash.test.ts`

Expected: FAIL because the resolver does not exist and `shell: true` still selects `cmd.exe`.

- [x] **Step 3: Spawn Bash explicitly**

Resolve Git for Windows Bash from sanitized PATH/ProgramFiles candidates and execute:

```ts
spawn(bashExecutable, ['-lc', input.command], {
  shell: false,
  cwd: context.cwd,
  env: sanitizedEnvironment(process.env),
  windowsHide: true,
  detached: process.platform !== 'win32',
});
```

If Windows Git Bash is absent, return a recoverable ToolResult explaining that Git for Windows is
required. Do not fall back to `cmd.exe`, PowerShell, or WSL.

- [x] **Step 4: Document the prerequisite and verify GREEN**

Run: `pnpm exec vitest run tests/tools/bash.test.ts tests/e2e/demo.test.ts`

Expected: PASS on the current Git-for-Windows environment.

### Task 6: Complete redacted MCP status and name mapping

**Files:**
- Modify: `src/extensions/mcp/manager.ts`
- Modify: `src/extensions/mcp/result-normalizer.ts`
- Modify: `src/extensions/mcp/types.ts`
- Modify: `src/extensions/commands/builtins/mcp.ts`
- Test: `tests/extensions/mcp/manager.test.ts`
- Test: `tests/extensions/mcp/result-normalizer.test.ts`
- Test: `tests/extensions/commands/router.test.ts`

- [x] **Step 1: Write failing mapping/redaction tests**

Assert `McpServerStatus` contains frozen `{ originalName, localName }` mappings, `/mcp status demo`
renders them, and a failed server whose error contains `token=visible-value` exposes only `[REDACTED]`.
Assert resource-link `description` is preserved while embedded resource bodies remain excluded.

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm exec vitest run tests/extensions/mcp tests/extensions/commands/router.test.ts`

Expected: FAIL on missing mappings/description and raw manager error text.

- [x] **Step 3: Store the existing tool-name map in status**

Build `McpToolNameMap` once after filtering, pass its entries into the ready server record, and expose
a copied frozen array on `McpServerStatus`. Keep schemas, descriptions, and credentials out of it.

- [x] **Step 4: Redact at the status boundary**

Run every `failedServer` message through `redactSensitive` even though `McpClient` already redacts
transport errors. This is defense in depth for alternate callers and future error sources.

- [x] **Step 5: Render mappings and verify GREEN**

Extend the display-safe command summary with `transport` and `toolMappings`; render mapping rows below
the selected server. Run the command from Step 2 and expect PASS.

### Task 7: Reject invalid Agent Loop completions

**Files:**
- Modify: `src/core/agent-loop/loop.ts`
- Modify: `tests/core/agent-loop/loop.test.ts`

- [x] **Step 1: Write failing tests**

```ts
it('fails an empty assistant response', async () => {
  const result = await runAgentTurn(configFor([{ type: 'message_stop', stopReason: 'end_turn' }]));
  expect(result.status).toBe('failed');
  expect(result.error?.message).toContain('empty');
});

it.each([0, -1])('rejects maxSteps=%s', async (maxSteps) => {
  const result = await runAgentTurn({ ...baseConfig, maxSteps });
  expect(result.status).toBe('failed');
});
```

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm exec vitest run tests/core/agent-loop/loop.test.ts`

Expected: FAIL because empty content completes and non-positive maxSteps is accepted.

- [x] **Step 3: Add minimal validation**

Validate `maxSteps` as a positive integer before the loop. When no tool calls exist, require at least
one non-empty text or opaque assistant block; otherwise return `LLMError('Provider returned an empty assistant response')`.

- [x] **Step 4: Run focused tests and verify GREEN**

Run the command from Step 2. Expected: PASS.

### Task 8: Preserve LLM text/tool stream order in the TUI

**Files:**
- Modify: `src/tui/hooks/useAgentTurn.ts`
- Modify: `src/tui/app.tsx`
- Modify: `tests/tui/useAgentTurn.test.tsx`
- Create: `tests/tui/render-order.test.tsx`

- [x] **Step 1: Write the failing render-order test**

Feed `text_delta('Let me check')`, then two distinct tool events, then `text_delta('Done')`. Render the
timeline and assert the frame order is text → tool → tool → text.

- [x] **Step 2: Run tests and verify RED**

Run: `pnpm exec vitest run tests/tui/useAgentTurn.test.tsx tests/tui/render-order.test.tsx`

Expected: FAIL because App renders every tool before the accumulated text.

- [x] **Step 3: Replace split state with an ordered timeline**

```ts
export type AgentUiEntry =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'tool'; readonly id: string; readonly name: string };

export interface AgentUiState { readonly entries: readonly AgentUiEntry[] }
```

Merge adjacent text deltas but never move them across a tool entry. Flush buffered text before reducing
a tool event. Render `entries` in order in `App`; do not keep parallel `text` and `toolCalls` arrays.

- [x] **Step 4: Run focused tests and verify GREEN**

Run the command from Step 2. Expected: PASS.

### Task 9: Verification and documentation reconciliation

**Files:**
- Modify: `docs/M2/CHECKLIST.md`
- Modify: `docs/M2/HANDOFF.md`
- Modify: `AGENTS.md`
- Modify: `CLAUDE.md`

- [x] **Step 1: Run complete local gates**

```text
pnpm typecheck
pnpm lint
pnpm test
pnpm test:coverage
pnpm performance:local
pnpm performance:extensions
git diff --check
```

Expected: every command exits 0. Repeat the Bash cancellation test ten times after the full suite.

- [x] **Step 2: Run a secret-like diff scan**

Scan production/document additions for hard-coded API keys, tokens, secrets, and passwords. Test-only
fake values are allowed only when obviously synthetic.

- [x] **Step 3: Update evidence-backed M2 status**

Record exact test/coverage/performance results and leave cross-platform CI items unchecked until a real
remote matrix run exists. Keep `AGENTS.md` and `CLAUDE.md` synchronized.

- [ ] **Step 4: Commit the repair branch**

```text
git add AGENTS.md CLAUDE.md README.md docs/M2 docs/superpowers/plans \
  src/bootstrap.ts src/index.ts src/core src/extensions src/lib src/tools src/tui \
  tests/bootstrap.test.ts tests/core tests/extensions tests/tools tests/tui
git commit -m "fix(m2): resolve confirmed development issues"
```
