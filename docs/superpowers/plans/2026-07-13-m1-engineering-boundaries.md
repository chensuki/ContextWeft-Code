# M1 Engineering Boundaries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the M1 documentation with the minimum prompt, turn-state, streaming, retry, filesystem, process, and UI boundaries required for a reliable Agent CLI MVP.

**Architecture:** Keep M1 focused on one in-memory conversation and one active Agent Turn. Stable behavior lives in the system prompt, dynamic runtime facts live in a context message, tools remain Function Calling schemas, and future capabilities reuse real interfaces without empty placeholder modules.

**Tech Stack:** Markdown, Node.js 20+, TypeScript 5+, Anthropic SDK, React, Ink, Zod, Vitest, Biome.

---

### Task 1: Record the M1 engineering boundary in the SRS

**Files:**
- Modify: `docs/ContextWeftCode-need.md`

- [ ] Add an M1 boundary subsection after the milestone table that distinguishes required runtime correctness from deferred product capabilities.
- [ ] State that M1 includes stable/dynamic prompt separation, one active Turn, one pending message, pre-stream-only retry, non-idempotent tool protection, normalized paths, sanitized Bash environments, and recoverable context-limit errors.
- [ ] State that Prompt Cache, token estimation, compression, persistence, P2/P4/P5, Skill, Memory, Hook, and multi-model implementations remain outside M1.
- [ ] State that future extensibility must reuse `LlmClient`, prompt builders, `PermissionChecker`, and `AgentStepSnapshot`, without empty framework modules.
- [ ] Run `git diff --check -- docs/ContextWeftCode-need.md`; expect exit code 0.

### Task 2: Define Prompt, Turn, and streaming contracts

**Files:**
- Modify: `docs/M1/SPEC.md`

- [ ] Add `buildSystemPrompt()` and `buildRuntimeContext()` contracts; prohibit cwd and tool-schema duplication in the system prompt.
- [ ] Define SDK-independent `LlmClient`, `LlmStreamEvent`, `TokenUsage`, and optional cache-usage metadata.
- [ ] Replace the session-shaped Agent Loop contract with `runAgentTurn()` accepting existing messages and one user message.
- [ ] Define message ownership: TUI owns in-memory multi-turn history; Agent Loop owns only the active Turn.
- [ ] Define one-active-Turn and one-pending-message state transitions, including cancellation behavior.
- [ ] Define pre-stream retry, post-stream failure, cancellation propagation, and non-idempotent WriteFile/EditFile/Bash behavior.
- [ ] Add deterministic filesystem rules for cwd resolution, UTF-8, BOM, line endings, binary input, atomic writes, and concurrent EditFile changes.
- [ ] Add Bash output limits, exit metadata, sensitive-environment filtering, and direct-child termination requirements.
- [ ] Add recoverable context-limit behavior without token estimation or compression.
- [ ] Run `git diff --check -- docs/M1/SPEC.md`; expect exit code 0.

### Task 3: Map every boundary to implementation work

**Files:**
- Modify: `docs/M1/TASKS.md`

- [ ] Add `react` to runtime installation and `@types/react` to development installation; specify TypeScript JSX configuration.
- [ ] Add LLM domain interfaces, Anthropic event adaptation, model configuration, stream-fragment, and retry-boundary tests.
- [ ] Add shared path resolution, text decoding, atomic writing, EditFile conflict detection, Bash environment filtering, output limits, and cancellation tests.
- [ ] Replace `runAgentLoop` work with `runAgentTurn`, explicit message input, ordered content blocks, and no post-stream replay.
- [ ] Replace the current system-prompt task with separate stable system-prompt and runtime-context builders.
- [ ] Add the one-active-Turn/one-pending-message TUI state machine and batched rendering work.
- [ ] Add integration tests proving no duplicate tool execution, no API Key inheritance, correct cancellation cleanup, and recoverable context-limit errors.
- [ ] Run `git diff --check -- docs/M1/TASKS.md`; expect exit code 0.

### Task 4: Add executable acceptance evidence

**Files:**
- Modify: `docs/M1/CHECKLIST.md`

- [ ] Add prompt-separation and no-tool-schema-duplication checks.
- [ ] Add fragmented tool-input, ordered content-block, and multi-turn history checks.
- [ ] Add one-pending-message capacity and automatic next-Turn checks.
- [ ] Add pre-stream retry and post-stream no-replay checks.
- [ ] Add normalized path, UTF-8/BOM, CRLF/LF, binary rejection, atomic-write, and EditFile conflict checks.
- [ ] Add Bash environment sanitization, bounded-output, exit metadata, and cancellation cleanup checks.
- [ ] Add recoverable context-limit and React/TSX typecheck checks.
- [ ] Run `git diff --check -- docs/M1/CHECKLIST.md`; expect exit code 0.

### Task 5: Synchronize project instructions

**Files:**
- Modify: `AGENTS.md`
- Modify: `CLAUDE.md`

- [ ] Register `react` under the TUI runtime stack and `@types/react` under development types.
- [ ] Add the prompt and runtime-context files plus the LLM domain-interface file to the M1 directory tree.
- [ ] Add concise M1 engineering-boundary rules: no dynamic facts/tool-schema duplication in system prompt, one active Turn, one pending message, no post-stream replay, and no secrets in Bash environments.
- [ ] Keep AGENTS.md and CLAUDE.md semantically identical apart from their names and introductory tool wording.
- [ ] Run `git diff --check -- AGENTS.md CLAUDE.md`; expect exit code 0.

### Task 6: Verify cross-document traceability

**Files:**
- Verify: `docs/ContextWeftCode-need.md`
- Verify: `docs/M1/SPEC.md`
- Verify: `docs/M1/TASKS.md`
- Verify: `docs/M1/CHECKLIST.md`
- Verify: `AGENTS.md`
- Verify: `CLAUDE.md`

- [ ] Check that prompt separation, Turn ownership, pending-message capacity, retry boundary, non-idempotency, filesystem rules, Bash sanitization, and context-limit behavior each appear in SPEC, TASKS, and CHECKLIST.
- [ ] Check that Prompt Cache, compression, persistence, P2/P4/P5 implementation, and empty future framework modules are not added to M1 tasks.
- [ ] Check that `cacheRead` and `cacheWrite` are optional metadata rather than required M1 behavior.
- [ ] Check that all local Markdown references resolve and task/checklist identifiers remain unique.
- [ ] Run `git diff --check`; expect exit code 0.
- [ ] Review `git status --short` and confirm no source-code or dependency-manifest files changed.
