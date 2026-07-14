# M1 Document Consistency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the SRS, M1 specification, task breakdown, acceptance checklist, and project instructions describe one implementable and testable M1 scope.

**Architecture:** Treat the SRS as the product baseline while correcting its internal contradictions. Define the precise M1 subset in SPEC, map every contract to implementation work in TASKS, and map every requirement to executable evidence in CHECKLIST. Keep AGENTS.md and CLAUDE.md synchronized with the resulting dependency and security rules.

**Tech Stack:** Markdown, TypeScript 5 contracts, Node.js 20+, pnpm, Anthropic SDK, Ink, Zod, Vitest, Biome.

---

### Task 1: Correct the SRS baseline

**Files:**
- Modify: `docs/ContextWeftCode-need.md`

- [ ] Rename the permission defense levels from L1-L5 to P1-P5 so they cannot be confused with the five architecture layers.
- [ ] Change M1 from FR-008-L1 to FR-008-P1+P3 and change M4 to the remaining P2/P4/P5 gates.
- [ ] State that M1 delivers explicit FR-001 and FR-003 subsets; move history navigation and cross-process recovery to later milestones.
- [ ] Replace the OS-keychain-only API-key requirement with process-environment injection, no application persistence, no logs, and no repository commits.
- [ ] Correct the core-module count from 13 to 15 and make the M1 DoD distinct from the full-product DoD.
- [ ] Run `git diff --check -- docs/ContextWeftCode-need.md`; expect no whitespace errors.

### Task 2: Close the M1 specification contracts

**Files:**
- Modify: `docs/M1/SPEC.md`

- [ ] Fix the SRS relative link and explicitly list the M1 subsets of FR-001, FR-003, and FR-008.
- [ ] Define `ToolSpec.outputSchema`, a consistent text-based `ToolResult`, `isRecoverable`, and registry-owned default timeouts.
- [ ] Define the Agent Loop dependencies, serializable step snapshot, normalized `{name,input}` loop signature, and exclusion of cross-process resume.
- [ ] Specify a terminal-reliable multiline key and make history navigation out of scope for M1.
- [ ] Define API-key loading, redaction, platform-neutral shell behavior, and measurable performance sampling.
- [ ] Run `git diff --check -- docs/M1/SPEC.md`; expect no whitespace errors.

### Task 3: Repair task dependencies and implementation coverage

**Files:**
- Modify: `docs/M1/TASKS.md`

- [ ] Move shared core types before LLM formatting and add the logger task before any runtime module.
- [ ] Add the declared dependencies for JSON Schema conversion and Vitest coverage; specify Node `--env-file` rather than adding dotenv.
- [ ] Add registry-owned validation, permission, timeout, error-normalization, and output-validation tasks.
- [ ] Add tests for tool schemas, recoverability, all Grep options, concurrency, snapshots, loop signatures, and platform-neutral commands.
- [ ] Remove prompt caching from M1 because it is not required by the approved scope.
- [ ] Replace the macOS/Linux-only fallback with Windows, Linux, and macOS acceptance expectations.
- [ ] Run `git diff --check -- docs/M1/TASKS.md`; expect no whitespace errors.

### Task 4: Make every acceptance item executable

**Files:**
- Modify: `docs/M1/CHECKLIST.md`

- [ ] Make `.env` optional and validate environment injection without requiring a secret file.
- [ ] Repair the automatic-directory test so the directory does not exist before WriteFile runs.
- [ ] Add structured-error, output-schema, uniform-timeout, Grep-option, concurrent-tool, snapshot, and normalized-loop-signature checks.
- [ ] Add the missing `mkfs` dangerous-pattern test and use P1/P3 terminology.
- [ ] Replace Unix-only commands with Node-based cross-platform fixtures.
- [ ] Specify performance sample count, warm-up, percentile calculation, and separation of local and live-network results.
- [ ] Permit audited paths and commands while requiring credential redaction.
- [ ] Run `git diff --check -- docs/M1/CHECKLIST.md`; expect no whitespace errors.

### Task 5: Synchronize project instructions

**Files:**
- Modify: `AGENTS.md`
- Modify: `CLAUDE.md`

- [ ] Update the M1 permission terminology to P1+P3.
- [ ] Register `fast-glob` and `zod-to-json-schema` in the locked runtime dependencies and `@vitest/coverage-v8` in development tooling.
- [ ] State that API keys are read only from `process.env`; local `.env` is an optional developer injection mechanism and must remain ignored.
- [ ] Keep AGENTS.md and CLAUDE.md semantically identical apart from their file names and tool-specific introductory wording.
- [ ] Run `git diff --check -- AGENTS.md CLAUDE.md`; expect no whitespace errors.

### Task 6: Cross-document verification

**Files:**
- Verify: `docs/ContextWeftCode-need.md`
- Verify: `docs/M1/SPEC.md`
- Verify: `docs/M1/TASKS.md`
- Verify: `docs/M1/CHECKLIST.md`
- Verify: `AGENTS.md`
- Verify: `CLAUDE.md`

- [ ] Search for obsolete permission references `FR-008-L1`, `L1 + L3`, and `L1+L3`; expect no M1 permission references using architecture-layer notation.
- [ ] Search for `is_recoverable`, `outputSchema`, uniform timeout, loop signature, snapshot, `mkfs`, and Grep option coverage; expect each requirement in SPEC, TASKS, and CHECKLIST.
- [ ] Search for conflicting API-key language, mandatory `.env`, OS-keychain-only storage, and macOS/Linux-only acceptance; expect none.
- [ ] Search for placeholders and broken relative links; expect none.
- [ ] Run `git diff --check`; expect no whitespace errors.
- [ ] Review `git diff --stat` and `git diff`; confirm only approved documentation files changed.
