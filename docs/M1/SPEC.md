# M1 MVP — 最小闭环详细规格

> 里程碑:M1(脚手架 → 跑通最小闭环)
> 预计工期:15 个工作日
> 关联 SRS:`../ContextWeftCode-need.md` FR-001 基础 TUI / FR-002 / FR-003 运行期主循环 / FR-008(P1+P3)

## 1. 目标

**一句话**:用户启动 CLI,在终端输入自然语言,LLM 自主调用 6 个工具读写本地文件,完成编码任务。

**Demo 场景**(必须能跑通):
1. 用户:`读 README.md`
2. LLM 调用 `ReadFile(/path/README.md)`,UI 显示工具调用 + 文件内容
3. 用户:`创建一个 hello.txt,内容是 "hello world"`
4. LLM 调用 `WriteFile(./hello.txt, "hello world")`,UI 显示成功
5. 用户退出

## 2. 范围(In Scope)

| FR | 范围 |
|----|------|
| **FR-001 TUI 子集** | Ink 渲染、用户输入框、流式文本、工具调用可视化;历史回溯后续实现 |
| **FR-002 6 工具** | ReadFile / WriteFile / EditFile / Bash / Glob / Grep 全部实现 |
| **FR-003 运行期子集** | 主循环 + 终止判定 + 工具并发 + 死循环检测 + 可序列化 step snapshot |
| **FR-008 权限 P1** | 工具白名单(只允许注册过的工具) |
| **FR-008 权限 P3** | Bash 工具的危险命令模式匹配 + 阻断 |

## 3. 非范围(Out of Scope,M1 不做)

- FR-004 MCP、FR-005 Skill、FR-006 Slash、FR-007 Hook
- FR-001 历史输入回溯
- FR-003 / FR-015 跨进程断点恢复与会话持久化
- FR-008 P2 路径沙箱、P4 用户确认、P5 Worktree
- FR-009 上下文压缩、FR-010 记忆、FR-011 SubAgent
- FR-014 Plan 模式
- 多语言版本、Agent Teams

## 4. 模块清单与依赖

```
index.ts(入口)
  ├── tui/(UI)
  │     └── 消费 llm stream 事件
  ├── core/agent-loop(主循环)
  │     ├── 依赖 core/tool-registry
  │     └── 依赖 llm/(流式 LLM)
  ├── core/prompt/(稳定 system prompt + 动态 runtime context)
  ├── core/tool-registry(注册、schema 校验、权限、超时、错误归一化)
  │     ├── 依赖 tools/(6 个)
  │     └── 依赖 permissions/(P1 + P3)
  ├── tools/(6 个工具)
  ├── permissions/(P1 + P3 闸门)
  └── llm/(SDK 无关接口 + Anthropic adapter + Zod → JSON Schema)
```

## 5. 核心接口契约(TS 草案)

### 5.1 通用类型

```typescript
// src/core/types.ts
export type Role = 'user' | 'assistant' | 'system';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean; is_recoverable?: boolean };

export interface Message {
  role: Role;
  content: ContentBlock[] | string;
  visibility?: 'visible' | 'internal';
}

export interface ToolResult {
  content: string;
  is_error: boolean;
  is_recoverable: boolean;
}
```

### 5.2 工具接口

```typescript
// src/core/tool-registry/types.ts
export interface ToolSpec {
  name: string;             // 唯一标识
  description: string;      // LLM 决定何时调用的关键文案
  inputSchema: ZodSchema;   // Zod schema,运行时校验
  outputSchema: ZodSchema;  // ToolResult schema,执行后校验
}

export interface Tool {
  spec: ToolSpec;
  run(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

export interface ToolContext {
  cwd: string;
  abortSignal: AbortSignal;
}

export interface ToolRegistryConfig {
  defaultTimeoutMs?: number;  // 默认 30_000,所有工具统一生效
  checkPermission: (toolName: string, input: unknown, ctx: ToolContext) => PermissionDecision;
}

export interface PermissionDecision {
  allowed: boolean;
  reason?: string;
}
```

`ToolRegistry.execute()` 是唯一执行入口,依次完成:P1 白名单 → input schema 校验 → P3 审计(仅 Bash)→ 超时控制 → 异常归一化 → output schema 校验。工具实现不得各自发明不同的错误结构。

### 5.3 LLM 流式接口

```typescript
// src/llm/types.ts
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export type LlmStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'tool_input_delta'; index: number; toolUseId: string; name: string; partialJson: string }
  | { type: 'content_block_stop'; index: number }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'message_stop'; stopReason: string }
  | { type: 'error'; error: LLMError };

export interface LlmStreamRequest {
  systemPrompt: string;
  messages: Message[];
  tools: LlmToolDefinition[];
  maxOutputTokens: number;
  abortSignal: AbortSignal;
}

export interface LlmToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmClient {
  stream(request: LlmStreamRequest): AsyncIterable<LlmStreamEvent>;
}
```

Anthropic adapter 负责把 SDK 事件转换为上述事件。`tool_input_delta.partialJson` 只在对应 `content_block_stop` 到达后解析;解析失败作为可恢复的协议错误结束当前 Turn,不得执行不完整工具输入。

### 5.4 Agent Turn 接口

```typescript
// src/core/agent-loop/types.ts
export interface AgentTurnConfig {
  systemPrompt: string;
  messages: Message[];
  userMessage: string;
  llmClient: LlmClient;
  toolRegistry: ToolRegistry;
  cwd: string;
  abortSignal: AbortSignal;
  maxSteps?: number;        // 默认 50
  loopWindow?: number;      // 死循环检测窗口,默认 5
  onEvent?: (event: LlmStreamEvent) => void;
  onStep?: (snapshot: AgentStepSnapshot) => void;
}

export interface AgentStepSnapshot {
  step: number;
  messages: Message[];
  recentToolSignatures: string[];
}

export interface AgentTurnResult {
  status: 'completed' | 'cancelled' | 'failed';
  messages: Message[];
  steps: number;
  usage: TokenUsage;
  durationMs: number;
  error?: LLMError;
}
```

`runAgentTurn(config)` 只处理一条新用户消息,从首次 LLM 请求运行到模型不再返回 tool-use、用户取消或终止错误。每个 Turn 调用 `buildRuntimeContext({ cwd, platform: process.platform })`,把 runtime context message 放在本轮 user message 之前。TUI 会话状态持有跨 Turn 的 `messages`;Agent Loop 不持有会话级可变状态,不修改传入数组,返回包含本 Turn 新消息的新数组。

Assistant 的 text/tool-use content block 按模型原始顺序保存。同一响应包含多个 tool-use 时可以并发执行,但所有 tool-result 必须按原 tool-use 顺序组成下一条 user message。每步完成后产生可 JSON 序列化的 `AgentStepSnapshot`;M1 不写入会话文件。死循环签名由规范化的 `{ name, input }` 生成,对象 key 排序后序列化;工具返回文本不参与签名。

### 5.5 Prompt 构建契约

```typescript
// src/core/prompt/index.ts
export function buildSystemPrompt(): string;

export function buildRuntimeContext(input: {
  cwd: string;
  platform: NodeJS.Platform;
}): Message;
```

- system prompt 只包含稳定的行为规则、安全规则和工具使用原则。
- cwd、platform 等动态事实放入每个 Turn 的 `visibility: 'internal'` runtime context user message,不写进 system prompt,也不在 TUI 对话历史中渲染。
- 工具 name、description 和 input schema 由 ToolRegistry 转换为 `LlmToolDefinition`,只通过 `LlmStreamRequest.tools` 提交,不复制到 prompt。ToolResult output schema 仍由 ToolRegistry 在本地验证。
- M1 不实现 Prompt Cache、Skill/Memory/Hook provider 或 Prompt 注册表。

## 6. 6 工具详细规格

| 工具 | name | input(Zod) | 实现要点 |
|------|------|-----------|---------|
| ReadFile | `ReadFile` | `{ file_path: string, offset?: number, limit?: number }` | fs.readFile,带 size 截断(> 50KB 报错 + 提示用 offset/limit) |
| WriteFile | `WriteFile` | `{ file_path: string, content: string }` | fs.writeFile,自动 mkdir -p 父目录 |
| EditFile | `EditFile` | `{ file_path: string, old_string: string, new_string: string }` | 字符串匹配,old_string 必须唯一 |
| Bash | `Bash` | `{ command: string, timeout?: number }` | child_process.spawn + P3 危险命令审计;输入 timeout 不得超过注册表上限 |
| Glob | `Glob` | `{ pattern: string, cwd?: string }` | fast-glob,默认 cwd |
| Grep | `Grep` | `{ pattern: string, cwd?: string, glob?: string, context?: number }` | ripgrep 优先,fallback Node 实现 |

**通用约束**:
- 所有工具共用 `ToolResult` output schema,失败时必须明确 `is_recoverable`。
- 默认超时 30 秒,由 ToolRegistry 统一执行;Bash 可请求更短超时。
- 工具结果 > 5000 chars → 头尾各保留 1500 chars + 截断提示。
- Grep 的 `pattern` 是正则,`glob` 用于文件类型过滤,`context` 是匹配前后行数。
- ReadFile、Glob、Grep 是只读操作;WriteFile、EditFile、Bash 视为非幂等操作,执行后不得由 LLM retry 自动重放。

### 6.1 文件语义

- 所有文件路径先以会话 cwd 解析再规范化,统一返回绝对路径。M1 不限制规范化结果必须位于 cwd 内;P2 路径沙箱后续接入同一解析入口。
- 文本文件按 UTF-8 读取;开头 BOM 可识别并从返回内容移除。包含 NUL byte 或无法按 UTF-8 解码的文件返回不可恢复的二进制文件错误。
- WriteFile 写入 UTF-8 无 BOM,先写同目录临时文件,成功后 rename 到目标路径;失败时清理临时文件。
- EditFile 保留原文件 BOM 与 CRLF/LF 风格。完成唯一匹配后、写入前再次读取文件;内容已变化则返回可恢复的冲突错误,不得覆盖新内容。
- offset / limit 以 1-based 文本行计数。大文件未提供 limit 时按 §6 的大小规则返回提示,不隐式读取完整文件。

### 6.2 Bash 进程语义

- 结果必须区分 `exitCode`、`signal`、`timedOut` 和 `cancelled`,并分别生成结构化 ToolResult。
- stdout + stderr 捕获总量上限为 1 MiB;超过上限后只保留头尾内容和截断标记,不得持续增长内存。
- 子进程环境从 `process.env` 复制后,移除 `ANTHROPIC_API_KEY` 以及名称匹配 `/(API_KEY|TOKEN|SECRET|PASSWORD)$/i` 的变量。
- timeout 或 AbortSignal 触发时终止 shell 及其直接子进程。完整操作系统级进程树隔离不属于 M1。

## 7. 6 大工具的 LLM description(直接给 LLM 看)

> description 决定 LLM 何时调用,**必须清晰**:

```
ReadFile: "Reads a file from the local filesystem. Use this when you need to read the contents of an existing file. Returns the file contents as text. For large files, use offset and limit to read a portion."

WriteFile: "Writes a file to the local filesystem, creating it if it doesn't exist or overwriting it if it does. The parent directory will be created automatically. Use this to create new files or completely replace existing ones."

EditFile: "Performs a string replacement in a file. The old_string must match exactly and appear exactly once in the file. Use this for precise edits rather than rewriting the whole file."

Bash: "Executes a shell command and returns the output. Use this for running tests, git commands, listing files (or prefer Glob/Grep tools when appropriate), and other shell operations. Commands are subject to safety checks."

Glob: "Finds files matching a glob pattern, returning absolute paths. Use this to discover files by name pattern rather than searching content."

Grep: "Searches file contents using a regex pattern. Returns matching lines with file paths and line numbers. Use this to find code or text patterns across the codebase."
```

## 8. 危险命令清单(P3 审计)

```typescript
const DANGEROUS_PATTERNS = [
  /rm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-rf|-fr)\s+\//,  // rm -rf /
  /\bsudo\b/,
  /\bcurl\b.*\|\s*(ba)?sh\b/,                             // curl | sh
  /\bwget\b.*\|\s*(ba)?sh\b/,
  /\bchmod\s+777\b/,
  /\bdd\s+if=/,
  /\bmkfs\b/,
  /:(){\s*:\|:&\s*};:/,                                   // fork bomb
];
```

任一命中 → 返回 `{ content: "Dangerous command blocked by P3 policy", is_error: true, is_recoverable: false }`。

## 9. TUI 规格

- **布局**:上方滚动对话历史(70%) + 下方用户输入框(30%)
- **流式渲染**:每个 token 立即追加,不阻塞输入
- **工具调用可视化**:`🔧 ReadFile(/path/to/file)` 灰色行
- **工具结果**:成功 → 绿色前缀 ✅,失败 → 红色前缀 ❌
- **快捷键**:`Ctrl+C` 中断当前请求;空闲时再次按下退出
- **历史回滚**:M1 不实现,后续里程碑补齐完整 FR-001
- **多行输入**:`Ctrl+O` 插入换行,Enter 提交。实现前必须用 Ink 按键事件测试确认 Ctrl+O 可独立识别;M1 不依赖终端无法稳定区分的 Shift+Enter
- **Turn 状态**:同一会话只允许一个活跃 Turn。运行中仍可编辑输入;首次提交保存为一条 pending message,再次提交只显示忙碌提示且不得覆盖 pending message。
- **Pending 消费**:当前 Turn 完成、失败或被取消后,若应用未退出且存在 pending message,立即清空 pending 槽并启动下一 Turn。
- **流式批量刷新**:文本增量可以逐事件接收,但 React state 更新应在同一渲染周期内合并,避免每个 token 重绘完整组件树。

## 10. 错误处理策略

| 错误类型 | 处理 |
|---------|------|
| LLM API 429/5xx,首个流事件前 | 遵守 Retry-After,否则指数退避 + jitter,最多重试 3 次 |
| 已收到任一流事件后断流 | 保留已接收事件,以可恢复错误结束 Turn;不得自动重放请求或工具 |
| LLM API 4xx(其他) | 不重试,直接报错退出 |
| 工具执行异常 | 转 `ToolResult { content, is_error: true, is_recoverable }` 返回 LLM |
| 工具达到注册表 deadline | 通过 AbortSignal 终止;返回 `is_recoverable: true` 的超时错误 |
| 死循环(> 50 步) | 终止 Loop,显示警告 |
| 用户 Ctrl+C | 请求运行中则通过 AbortSignal 中断;空闲时退出并显示本次会话摘要 |
| 上下文超限 | 转换为可恢复领域错误,提示缩短输入或开始新会话;M1 不估算、不压缩 |

## 11. 配置、安全与跨平台约束

- API Key 只通过 `process.env.ANTHROPIC_API_KEY` 读取。shell 环境是默认注入方式;开发者可用 Node.js `--env-file=.env` 注入被 git 忽略的本地文件。
- 应用不得创建、修改或回显 `.env`,不得把 API Key 写入日志、错误、快照或工具结果。
- 日志允许记录经审计的工具名、路径和命令,但必须脱敏凭据、Authorization header、URL 用户信息和疑似 token。
- Bash 使用当前平台 shell;自动化测试使用 `node -e` 构造成功、失败和超时命令,不得依赖 `ls`、`sleep`、`false` 等单平台命令。
- `CLAUDE_MODEL` 缺失时使用项目登记的默认模型;空字符串或不合法配置在启动时失败,不得等到首轮请求才暴露。
- Ctrl+C 使用同一个 AbortSignal 传播到 LLM stream、ToolRegistry 和 Bash。Turn 结束时必须清理 retry timer、stream 订阅和子进程,并把 TUI busy 状态恢复为 false。

## 12. 验收标准(完整版见 CHECKLIST.md)

**功能验收**:见 §1 的 Demo 场景必须 100% 跑通。
**性能验收**:每项预热 5 次后采集 30 次,按 nearest-rank 计算 P95。冷启动 < 1.0s;真实 API 首 token < 500ms;本地 mock LLM + mock 工具的 Loop 框架开销 < 2.0s。真实网络结果单独记录环境,不以 mock 数据冒充网络指标。
**安全验收**:危险命令 100% 拦截,API Key 不出现在日志或错误信息中。
**工程验收**:单测覆盖率 ≥ 80%,biome 无警告,tsc 无报错。
