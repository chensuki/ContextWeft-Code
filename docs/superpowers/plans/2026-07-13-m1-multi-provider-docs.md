# M1 Multi-Provider LLM Documentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the project instructions, SRS, M1 specification, task breakdown, and acceptance checklist consistently describe one Anthropic Messages adapter supporting Anthropic, GLM, DeepSeek, and MiniMax through startup-selected Provider profiles.

**Architecture:** Core continues to depend on the SDK-independent `LlmClient`. One `AnthropicProtocolAdapter` uses `@anthropic-ai/sdk`; static `ProviderProfile` data supplies Base URL and authentication mode. Generic `LLM_*` variables select one Provider and one explicit model per process, while opaque response blocks preserve protocol-required thinking/signature data without exposing it in the TUI.

**Tech Stack:** Markdown, TypeScript interface drafts, PowerShell verification, Git

---

## File map

- Modify `AGENTS.md`: authoritative project technology, directory description, engineering boundary, and environment-variable contract.
- Modify `CLAUDE.md`: mirror the same project contract for Claude-based coding tools.
- Modify `docs/ContextWeftCode-need.md`: correct product scope, constraints, M1 boundary, milestone, and risk language.
- Modify `docs/M1/SPEC.md`: define Provider profiles, generic configuration, authentication isolation, opaque blocks, and compatibility behavior.
- Modify `docs/M1/TASKS.md`: make the implementation work items match the approved adapter design and its test matrix.
- Modify `docs/M1/CHECKLIST.md`: make startup, security, protocol, and engineering acceptance independently verifiable.
- Reference `docs/superpowers/specs/2026-07-13-m1-multi-provider-llm-design.md`: approved source of truth; do not modify it during execution.

Do not create code, `.env.example`, or README content in this documentation-only plan. Those artifacts remain tasks inside `docs/M1/TASKS.md` for M1 implementation.

### Task 1: Align AGENTS.md and CLAUDE.md

**Files:**
- Modify: `AGENTS.md:18-33,66,86-94,127-133`
- Modify: `CLAUDE.md:18-33,66,86-94,127-133`

- [ ] **Step 1: Record the legacy wording that must be removed**

Run:

```powershell
Select-String -Path AGENTS.md,CLAUDE.md -Pattern 'Anthropic Claude Sonnet|Anthropic adapter|ANTHROPIC_API_KEY=|CLAUDE_MODEL='
```

Expected: both files contain all four legacy patterns before editing.

- [ ] **Step 2: Replace the LLM technology row and directory description in both files**

Use the following exact technology row:

```markdown
| LLM 协议 / SDK | Anthropic Messages / `@anthropic-ai/sdk`(Anthropic、GLM、DeepSeek、MiniMax) |
```

Use the following exact directory description:

```text
│   ├── llm/                          ← SDK 无关接口 + AnthropicProtocolAdapter + Provider profiles
```

Do not add `openai` to the dependency table.

- [ ] **Step 3: Add the M1 Provider boundary to both files**

Append these bullets to `### M1 工程边界`:

```markdown
- M1 只实现 Anthropic Messages 协议,通过 `ProviderProfile` 支持 `anthropic` / `glm` / `deepseek` / `minimax`;不实现 OpenAI-compatible adapter
- 每次启动只激活一个 Provider 和一个显式模型;Agent Loop 只依赖 `LlmClient`,不得读取 Provider 或导入厂商 SDK
- 模型返回但 TUI 不展示的 thinking / signature 内容块必须作为 opaque block 原样往返,不得写入日志或普通快照
```

- [ ] **Step 4: Replace the environment section in both files**

Replace the old environment code block with this table and note:

```markdown
| 变量 | 必填 | 说明 |
|------|------|------|
| `LLM_PROVIDER` | 是 | `anthropic` / `glm` / `deepseek` / `minimax`;每次启动选择一个 |
| `LLM_MODEL` | 是 | 当前 Provider 的明确模型 ID;项目不提供默认模型 |
| `LLM_API_KEY` | 是 | 当前 Provider 的凭据;只允许从 `process.env` 读取 |
| `LLM_BASE_URL` | 否 | 覆盖 Provider 默认端点,用于国际站、本地代理或兼容网关 |
| `LOG_LEVEL` | 否 | `debug` / `info` / `warn` / `error`,默认 `info` |

`LLM_BASE_URL` 省略时由 Provider Profile 提供默认值。应用不得读取 `CLAUDE_MODEL` 或厂商专属 API Key 变量作为配置回退。
```

- [ ] **Step 5: Verify both instruction files**

Run:

```powershell
Select-String -Path AGENTS.md,CLAUDE.md -Pattern 'Anthropic Claude Sonnet|Anthropic adapter|ANTHROPIC_API_KEY=|CLAUDE_MODEL='
Select-String -Path AGENTS.md,CLAUDE.md -Pattern 'LLM_PROVIDER|LLM_MODEL|LLM_API_KEY|LLM_BASE_URL|AnthropicProtocolAdapter|ProviderProfile'
git diff --check -- AGENTS.md CLAUDE.md
```

Expected: the first command returns no matches; the second returns matches from both files for all configuration concepts; `git diff --check` exits 0.

- [ ] **Step 6: Commit the instruction alignment without including unrelated paths**

```powershell
git add -- AGENTS.md CLAUDE.md
git commit --only -m "docs: align project instructions with LLM providers" -- AGENTS.md CLAUDE.md
```

Expected: one commit containing only `AGENTS.md` and `CLAUDE.md`.

### Task 2: Correct the SRS scope and constraints

**Files:**
- Modify: `docs/ContextWeftCode-need.md:44-57`
- Modify: `docs/ContextWeftCode-need.md:277-285`
- Modify: `docs/ContextWeftCode-need.md:301-323`
- Modify: `docs/ContextWeftCode-need.md:327-336`

- [ ] **Step 1: Replace the product-scope statements**

In `### 2.1 In Scope`, replace the single Anthropic backend bullet with:

```markdown
- Anthropic Messages 协议作为首个 LLM 接入协议,通过 Provider Profile 支持 Anthropic、GLM、DeepSeek、MiniMax
```

In `### 2.2 Out of Scope`, replace `多 LLM 后端适配(仅 Anthropic)` with:

```markdown
- OpenAI-compatible 等第二协议、运行中模型切换、自动路由与跨 Provider 故障转移
```

- [ ] **Step 2: Replace the LLM and Function Calling constraints**

Use these exact bullets in §7:

```markdown
- **LLM 接入**:v1.0 首批支持 Anthropic、GLM、DeepSeek、MiniMax,统一使用 Anthropic Messages 协议;Core 仅依赖 `LlmClient`
- **Function Calling**:M1 内部工具契约保持 SDK 无关,由 Anthropic protocol adapter 转换为 Messages tools/content blocks
```

Keep the existing MCP and JSON-RPC constraints unchanged.

- [ ] **Step 3: Update the M1 milestone and engineering boundary**

Change the M1 milestone row to:

```markdown
| **M1** MVP | FR-001 基础 TUI / FR-002 / FR-003 运行期主循环 / FR-008(P1+P3) / Anthropic Messages 四 Provider Profile | TS P1 | 任选一个已配置 Provider 跑通终端最小闭环;不含历史回溯与跨进程恢复 |
```

Add this required boundary bullet after the retry bullet:

```markdown
- 单个 Anthropic protocol adapter 支持四个 Provider Profile;模型和 Provider 只在启动时选择,不进入 Agent Loop
```

Replace the final M1 exclusion paragraph with:

```markdown
M1 不实现 Prompt Cache、token 预估、上下文压缩、会话持久化、P2/P4/P5、Skill、Memory、Hook、OpenAI-compatible 等第二协议、运行中模型切换或自动路由。后续能力复用现有 `LlmClient`、Prompt 构建函数、`PermissionChecker` 和 `AgentStepSnapshot` 扩展;禁止为尚无 M1 消费者的能力预建空壳框架。
```

- [ ] **Step 4: Make the compatibility risk match the adopted architecture**

Replace R1 with:

```markdown
| R1 | Anthropic Messages 兼容实现存在内容块、认证和错误体差异 | 高 | 单协议 adapter + Provider Profile;四家使用同一离线契约测试,真实 API 测试发现漂移后只加最小特例 |
```

- [ ] **Step 5: Verify the SRS no longer contradicts M1**

Run:

```powershell
Select-String -Path docs/ContextWeftCode-need.md -Pattern '仅 Anthropic|多 LLM 后端适配|多模型后端|各厂商写 adapter'
Select-String -Path docs/ContextWeftCode-need.md -Pattern 'Anthropic Messages|Anthropic、GLM、DeepSeek、MiniMax|Provider Profile|第二协议'
git diff --check -- docs/ContextWeftCode-need.md
```

Expected: the first command returns no matches; the second returns the revised scope, constraint, milestone, boundary, and risk entries; `git diff --check` exits 0.

- [ ] **Step 6: Commit the SRS correction**

```powershell
git add -- docs/ContextWeftCode-need.md
git commit --only -m "docs: define multi-provider M1 scope" -- docs/ContextWeftCode-need.md
```

Expected: one commit containing only the SRS.

### Task 3: Extend the M1 specification with the exact adapter contract

**Files:**
- Modify: `docs/M1/SPEC.md:18-53`
- Modify: `docs/M1/SPEC.md:58-80`
- Modify: `docs/M1/SPEC.md:116-154`
- Modify: `docs/M1/SPEC.md:237-242`
- Modify: `docs/M1/SPEC.md:292-312`

- [ ] **Step 1: Add the LLM scope and module boundary**

Add this row to the In Scope table:

```markdown
| **LLM 接入** | 单 Anthropic Messages protocol adapter + Anthropic / GLM / DeepSeek / MiniMax Provider Profile;启动时选择一个 Provider 和模型 |
```

Add these Out of Scope bullets:

```markdown
- OpenAI-compatible 等第二协议、任意 Provider 插件、自动能力发现
- 运行中切换 Provider/模型、自动路由、跨 Provider 降级
- Thinking 内容展示或控制;协议要求的 thinking/signature opaque 往返属于正确性要求,不属于产品功能
```

Replace the `llm/` module line with:

```text
  └── llm/(SDK 无关接口 + Anthropic protocol adapter + Provider profiles + Zod → JSON Schema)
```

- [ ] **Step 2: Add an SDK-independent opaque content block**

Insert these types before `ContentBlock`, then add `OpaqueLlmBlock` to its union:

```typescript
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface OpaqueLlmBlock {
  readonly type: 'opaque_llm';
  readonly value: JsonValue;
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean; is_recoverable?: boolean }
  | OpaqueLlmBlock;
```

After the type block, state that only the LLM adapter can create opaque blocks from validated model response blocks; TUI, logger, tool dispatcher, and ordinary user input cannot render, log, execute, or construct them.

- [ ] **Step 3: Add Provider configuration and Factory contracts after `LlmClient`**

Insert this subsection after §5.3's `LlmClient` code block:

````markdown
#### 5.3.1 Provider 配置与 Factory

```typescript
export type LlmProvider = 'anthropic' | 'glm' | 'deepseek' | 'minimax';

export interface LlmConfig {
  readonly provider: LlmProvider;
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly maxOutputTokens: number;
}

export interface ProviderProfile {
  readonly id: LlmProvider;
  readonly defaultBaseUrl: string;
  readonly authMode: 'api-key' | 'auth-token';
}
```

| Provider | 默认 Base URL | SDK 认证选项 |
|---|---|---|
| `anthropic` | `https://api.anthropic.com` | `apiKey` |
| `glm` | `https://open.bigmodel.cn/api/anthropic` | `authToken` |
| `deepseek` | `https://api.deepseek.com/anthropic` | `apiKey` |
| `minimax` | `https://api.minimaxi.com/anthropic` | `apiKey` |

`createLlmClient` 必须显式传入最终 `baseURL`、项目 Logger 和 `maxRetries: 0`。`api-key` Profile 同时传 `authToken: null`;`auth-token` Profile 同时传 `apiKey: null`,避免 SDK 从厂商专属环境变量静默回退。SDK 内建重试关闭,统一使用项目的首事件前重试策略。
````

Change the adapter paragraph to name `AnthropicProtocolAdapter` and add:

```markdown
Adapter 必须按响应原顺序保存 text、tool-use 和经过白名单校验的 opaque blocks。下一轮请求原样还原 opaque block;未知内容块返回 `ProtocolError`,不得猜测或执行。
```

- [ ] **Step 4: Generalize Bash credential stripping and configuration rules**

Replace the Bash environment bullet with:

```markdown
- 子进程环境从 `process.env` 复制后,移除名称匹配 `/(API_KEY|TOKEN|SECRET|PASSWORD)$/i` 的变量,包括 `LLM_API_KEY` 和 SDK 可能读取的厂商专属凭据。
```

Replace the API Key and model bullets in §11 with:

```markdown
- 配置只从 `process.env.LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` / 可选 `LLM_BASE_URL` 读取。shell 环境是默认注入方式;开发者可用 Node.js `--env-file=.env` 注入被 git 忽略的本地文件。
- `LLM_PROVIDER`、`LLM_MODEL`、`LLM_API_KEY` 缺失、空字符串或 Provider 未登记时启动失败且不发请求;M1 不提供默认模型。
- `LLM_BASE_URL` 缺失时使用 Profile 默认值;覆盖值必须是绝对 HTTP(S) URL,非回环地址必须使用 HTTPS。
- 应用不得读取 `CLAUDE_MODEL` 或厂商专属 Key 变量作为配置回退;不得创建、修改或回显 `.env`,不得把凭据写入日志、错误、快照或工具结果。
```

Keep the existing logger, cross-platform shell, and AbortSignal bullets.

- [ ] **Step 5: Add Provider-aware error and compatibility rules**

Add these rows to §10:

```markdown
| Provider 返回未知或不一致内容块 | 转 `ProtocolError`,保留脱敏 Provider/request ID,不执行不完整 Tool Use |
| Provider 认证失败 | 转 `AuthError`,显示 Provider ID,不得显示 Key、Authorization 或完整响应体 |
```

Add this paragraph after the table:

```markdown
M1 不执行启动期网络能力探测。四个登记 Provider 的流式 Tool Calling 兼容性由离线契约 fixture 保证;当前选中 Provider 可运行真实集成测试以发现接口漂移。
```

- [ ] **Step 6: Verify the specification against the approved design**

Run:

```powershell
Select-String -Path docs/M1/SPEC.md -Pattern 'CLAUDE_MODEL|process.env.ANTHROPIC_API_KEY|Anthropic adapter'
Select-String -Path docs/M1/SPEC.md -Pattern 'AnthropicProtocolAdapter|ProviderProfile|opaque_llm|maxRetries: 0|LLM_PROVIDER|LLM_BASE_URL'
git diff --check -- docs/M1/SPEC.md
```

Expected: the first command returns no matches; the second finds every required contract; `git diff --check` exits 0.

- [ ] **Step 7: Commit the M1 specification**

```powershell
git add -- docs/M1/SPEC.md
git commit --only -m "docs: specify M1 provider adapter contract" -- docs/M1/SPEC.md
```

Expected: one commit containing only `docs/M1/SPEC.md`.

### Task 4: Rewrite the implementation tasks around one protocol adapter

**Files:**
- Modify: `docs/M1/TASKS.md:9-40`
- Modify: `docs/M1/TASKS.md:129-163`

- [ ] **Step 1: Generalize the scaffold configuration task**

Replace T1.6 with:

```markdown
- [ ] **T1.6** 写 `.env.example`:列出必填 `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` 和可选 `LLM_BASE_URL` / `LOG_LEVEL`,不包含真实凭据或默认模型
```

Keep `@anthropic-ai/sdk`; do not add `openai` to T1.8.

- [ ] **Step 2: Replace Phase 2 with the approved work breakdown**

Rename it to `## Phase 2 — LLM 协议适配与 Provider Profile(3 天)` and use exactly these tasks:

```markdown
- [ ] **T2.1** 实现 `src/llm/types.ts`:SDK 无关的 `LlmClient` / `LlmStreamRequest` / `LlmToolDefinition` / `LlmStreamEvent` / `TokenUsage` / `JsonValue` / `OpaqueLlmBlock`
- [ ] **T2.2** 实现 `src/llm/providers.ts`:登记 Anthropic / GLM / DeepSeek / MiniMax 的 `ProviderProfile`,包含默认 Base URL 与 `api-key` / `auth-token` 映射
- [ ] **T2.3** 实现 `src/llm/config.ts`:只读取并校验 `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` / 可选 `LLM_BASE_URL`;模型无默认值;非法配置启动失败且不联网
- [ ] **T2.4** 实现 `src/llm/factory.ts`:根据 Profile 显式构造 SDK Client,隔离 SDK 环境回退,注入项目 Logger,设置 `maxRetries: 0`,返回 `AnthropicProtocolAdapter`
- [ ] **T2.5** 实现 `src/llm/anthropic-protocol-adapter.ts`:把文本、tool input、block stop、usage、message stop 和错误转换为内部 async event stream
- [ ] **T2.6** 实现 `src/llm/format.ts`:内部 `Message` ↔ Anthropic Messages 格式互转,保持 text/tool-use/opaque block 原始顺序,普通输入不能构造 opaque block
- [ ] **T2.7** 实现 `src/llm/schema.ts`:Zod input/output schema → JSON Schema 转换(使用已登记的 `zod-to-json-schema`)
- [ ] **T2.8** 实现 `src/llm/errors.ts`:`LLMError` / `RateLimitError` / `AuthError` / `ProtocolError` / `ContextLimitError`,保留脱敏 Provider/request ID 并标明可恢复性
- [ ] **T2.9** 实现 `src/llm/retry.ts`:仅首个流事件前对 429/可重试 5xx/连接错误重试;优先 Retry-After,否则指数退避 + jitter,最多 3 次;AbortSignal 立即取消 timer
- [ ] **T2.10** 添加 `tests/fixtures/llm/{anthropic,glm,deepseek,minimax}/`:每家脱敏 SSE fixture 覆盖文本、Tool Calling、碎片参数、opaque block、stop/usage 和错误体
- [ ] **T2.11** 单测 `tests/llm/`:同一契约套件运行四家 fixture,并覆盖配置、认证隔离、格式往返、非法 JSON、未知 block、首事件前重试、首事件后不重试和 Abort 清理
- [ ] **T2.12** 写 `tests/llm/integration.test.ts`:仅在完整 `LLM_*` 配置存在时测试当前选中 Provider 的短文本与无副作用 Tool Calling,不得回显 Key 或隐藏推理内容

**Phase 2 Done 标志**:`LlmClient.stream()` 对四家 fixture 输出相同内部事件语义;碎片 Tool Use 只执行一次;opaque block 原样往返;SDK 环境回退与内建重试均被关闭。
```

- [ ] **Step 3: Update the integration task, schedule, and risk table**

Change T7.1's first phrase from `校验 env/model` to `校验 LLM Provider/model/key/base URL`.

Change T7.11's credential clause from `Bash 看不到 API Key` to `Bash 看不到 LLM 与厂商专属凭据`, and add `四 Provider fixture 契约一致`.

Use this summary timing:

```markdown
| 1 | 脚手架 | 1 | 1 |
| 2 | LLM 协议适配与 Provider Profile | 3 | 4 |
| 3 | 6 工具 + 注册表 | 3 | 7 |
| 4 | Agent Loop | 3 | 10 |
| 5 | 权限 P1+P3 | 1 | 11 |
| 6 | TUI | 3 | 14 |
| 7 | 集成 + 验收 | 2 | 16 |
```

Replace the Anthropic quota risk with:

```markdown
| Anthropic Messages 兼容行为漂移 | 四 Provider 共用离线契约测试;真实集成测试失败时先更新 fixture 并定位最小差异,不得直接复制厂商 adapter |
```

- [ ] **Step 4: Verify task coverage and numbering**

Run:

```powershell
Select-String -Path docs/M1/TASKS.md -Pattern 'ANTHROPIC_API_KEY|CLAUDE_MODEL|src/llm/client.ts|切换到 `claude-haiku'
Select-String -Path docs/M1/TASKS.md -Pattern 'T2\.([1-9]|1[0-2])\b|ProviderProfile|AnthropicProtocolAdapter|opaque block|tests/fixtures/llm|LLM_PROVIDER'
git diff --check -- docs/M1/TASKS.md
```

Expected: the first command returns no matches; T2.1 through T2.12 each appear once; required adapter/config/test terms are present; `git diff --check` exits 0.

- [ ] **Step 5: Commit the task rewrite**

```powershell
git add -- docs/M1/TASKS.md
git commit --only -m "docs: plan M1 provider adapter work" -- docs/M1/TASKS.md
```

Expected: one commit containing only `docs/M1/TASKS.md`.

### Task 5: Make acceptance criteria executable and run the consistency audit

**Files:**
- Modify: `docs/M1/CHECKLIST.md:8-17`
- Modify: `docs/M1/CHECKLIST.md:40-61`
- Modify: `docs/M1/CHECKLIST.md:97-124`
- Verify: `AGENTS.md`
- Verify: `CLAUDE.md`
- Verify: `docs/ContextWeftCode-need.md`
- Verify: `docs/M1/SPEC.md`
- Verify: `docs/M1/TASKS.md`

- [ ] **Step 1: Replace startup acceptance with generic configuration checks**

Replace A.2 and A.8, then add A.9 and A.10:

```markdown
- [ ] **A.2** 进程环境含非空 `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY`;若使用本地 `.env`,文件已被 git 忽略且仅通过 `pnpm dev:env` 注入
- [ ] **A.8** `LLM_PROVIDER` 缺失、空值或不在四个登记值中时启动失败且不发请求;`LLM_MODEL` 缺失或空值同样失败,项目不静默选择默认模型
- [ ] **A.9** `LLM_BASE_URL` 缺失时四个 Provider 分别解析到登记默认值;覆盖值接受 HTTPS 与回环 HTTP,拒绝其他明文 HTTP
- [ ] **A.10** 每次启动只创建当前 Provider 的一个 `LlmClient`;运行中没有 Provider/模型切换入口
```

- [ ] **Step 2: Generalize credential stripping and add protocol acceptance**

Replace B.22 with:

```markdown
- [ ] **B.22** **Bash 环境脱敏**:父进程设置 `LLM_API_KEY`、`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN` 和测试 TOKEN/SECRET/PASSWORD,Bash 子进程均读取不到
```

Replace C.11 and add C.16 through C.19:

```markdown
- [ ] **C.11** **Content block 顺序**:assistant 混合 text/tool-use/opaque block 时按模型原顺序保存;TUI、日志和工具调度均忽略 opaque block,下一轮请求原样回传;并发结果按 tool-use 原顺序回填
- [ ] **C.16** **四 Provider 契约**:Anthropic、GLM、DeepSeek、MiniMax 的脱敏 fixture 通过同一组文本流、单/多 Tool Use、碎片参数、stop、usage 和错误映射断言
- [ ] **C.17** **认证映射**:Anthropic/DeepSeek/MiniMax 只设置 SDK `apiKey`;GLM 只设置 `authToken`;未选认证字段显式为 `null`,进程残留 SDK 环境变量不能覆盖配置
- [ ] **C.18** **重试所有权**:SDK Client 的 `maxRetries` 为 0 且 Logger 为项目封装;429/5xx 注入时只有项目重试层产生最多 3 次首事件前请求
- [ ] **C.19** **未知协议块**:未知或结构非法的内容块转换为 `ProtocolError`,不渲染、不记录正文、不执行工具
```

- [ ] **Step 3: Extend security, engineering, and M1 DoD checks**

Add these checks:

```markdown
- [ ] **G.7** 配置错误、Provider 错误、日志、快照和 fixture 不含 `LLM_API_KEY`、Authorization、真实隐藏推理正文或可恢复凭据
- [ ] **H.8** `src/core/` 和 `src/tui/` 不导入 `@anthropic-ai/sdk`,不包含 `glm` / `deepseek` / `minimax` 条件分支
- [ ] **H.9** M1 运行时依赖包含 `@anthropic-ai/sdk` 且不包含 `openai`;四 Provider 差异只在 Profile 或有契约测试的最小协议分支
- [ ] **I.8** 任选四个登记 Provider 之一完成配置后可跑通同一 M1 闭环;其他 Provider 无需同时配置,运行中不切换
```

Extend I.7 so its boundary list includes `Provider/Profile/opaque block`.

- [ ] **Step 4: Run the cross-document legacy scan**

Run:

```powershell
$files = @('AGENTS.md','CLAUDE.md','docs/ContextWeftCode-need.md','docs/M1/SPEC.md','docs/M1/TASKS.md','docs/M1/CHECKLIST.md')
Select-String -Path $files -Pattern 'CLAUDE_MODEL|process\.env\.ANTHROPIC_API_KEY|仅 Anthropic|多模型后端|Anthropic adapter|src/llm/client\.ts'
```

Expected: no matches.

- [ ] **Step 5: Run the positive contract scan**

Run:

```powershell
$files = @('AGENTS.md','CLAUDE.md','docs/ContextWeftCode-need.md','docs/M1/SPEC.md','docs/M1/TASKS.md','docs/M1/CHECKLIST.md')
$required = @('LLM_PROVIDER','LLM_MODEL','LLM_API_KEY','LLM_BASE_URL','Anthropic','GLM','DeepSeek','MiniMax','ProviderProfile','opaque')
foreach ($term in $required) {
  $count = (Select-String -Path $files -SimpleMatch $term).Count
  if ($count -eq 0) { throw "Missing required term: $term" }
  Write-Output "$term=$count"
}
```

Expected: every term prints a count greater than zero and the command exits 0.

- [ ] **Step 6: Check formatting and inspect the final diff**

Run:

```powershell
git diff --check -- AGENTS.md CLAUDE.md docs/ContextWeftCode-need.md docs/M1/SPEC.md docs/M1/TASKS.md docs/M1/CHECKLIST.md
git diff --stat -- AGENTS.md CLAUDE.md docs/ContextWeftCode-need.md docs/M1/SPEC.md docs/M1/TASKS.md docs/M1/CHECKLIST.md
git status --short
```

Expected: `git diff --check` exits 0; the stat lists only the six intended files for this revision; `git status` may still show pre-existing unrelated changes, which must remain untouched.

- [ ] **Step 7: Commit the checklist and final consistency correction**

```powershell
git add -- docs/M1/CHECKLIST.md
git commit --only -m "docs: add M1 provider acceptance criteria" -- docs/M1/CHECKLIST.md
```

Expected: one commit containing only `docs/M1/CHECKLIST.md`; the legacy and positive scans still pass against committed content.
