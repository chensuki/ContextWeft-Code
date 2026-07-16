# M2 — TypeScript 扩展运行时详细规格

> 里程碑：M2（Extension Runtime）
>
> 状态：已确认，实施计划已编写
>
> 修订日期：2026-07-14
>
> 关联 SRS：`../ContextWeftCode-need.md` FR-004 / FR-005 / FR-006 / FR-007

## 1. 目标

M2 在不破坏 M1 Agent Loop 的前提下，为 TypeScript CLI 增加四类可配置扩展：

- Slash Command；
- `SKILL.md` Skill；
- MCP Client（STDIO + Streamable HTTP）；
- 安全生命周期 Hook。

用户修改项目配置或 Markdown 扩展文件后，无需重启 CLI。所有 MCP 工具继续经过
`ToolRegistry` 的 schema、权限、Hook、超时和输出校验链。

### 1.1 组合 Demo

M2 必须跑通以下闭环：

1. 用户执行 `/skill use mcp-review 检查示例项目`；
2. `CommandRouter` 激活项目级 `mcp-review/SKILL.md` 并提交后续任务；
3. Agent 根据 Skill 指令调用 `mcp__demo__inspect`；
4. `PreToolUse` Hook 审计并放行；
5. MCP Server 返回结构化结果；
6. `PostToolUse` Hook 追加审计 context；
7. LLM 输出最终回答；
8. 修改 MCP、Command、Skill 或 Hook 配置后，下一 Turn 使用新 generation。

该 Demo 分别用 STDIO fixture Server 和本地 Streamable HTTP fixture Server 运行。

## 2. 路线决策

### 2.1 TypeScript-first

从 M2 起只推进 TypeScript 产品能力。Python、Go、Java 不再与 TypeScript 并行开发；只有
TypeScript 版本完成全部目标功能并稳定后，才评估多语言行为复刻。

### 2.2 SDK 与依赖

| 能力 | 选型 | 原因 |
|------|------|------|
| MCP Client | `@modelcontextprotocol/sdk` v1.x | 2026-07-14 时官方仍推荐 v1.x；v2 处于 pre-alpha |
| MCP JSON Schema | `ajv`（2020-12 模式） | MCP 输入 schema 不能可靠地反向转换为 Zod |
| Markdown frontmatter | `yaml` | 不自行实现不完整的 YAML 解析器 |
| 文件监听 | `node:fs.watch` | M2 需求可由 Node 内置能力满足 |

M2 不使用 MCP v2 alpha 包。v2 稳定后的迁移必须作为独立 Spec，不与 M2 实现混合。

## 3. 范围

### 3.1 In Scope

- 用户级与项目级扩展配置；
- 配置合并、校验、环境变量模板和安全检查；
- 自动文件监听和显式 `/mcp reload`；
- 不可变 runtime generation 与 Turn lease；
- 内置 Slash Command 和 Markdown Prompt Command；
- `SKILL.md` 元数据发现、显式/模型按需激活和资源读取；
- MCP STDIO 与 Streamable HTTP Client；
- MCP tool discovery、命名空间、JSON Schema 校验和结果归一化；
- `SessionStart` / `SessionEnd` / `PreToolUse` / `PostToolUse` shell Hook；
- TUI 状态展示、组合 e2e、跨平台 CI 和文档。

### 3.2 Out of Scope

- MCP legacy HTTP+SSE；
- OAuth、动态客户端注册、token refresh；
- MCP sampling、elicitation、tasks；
- MCP resources、prompts、server instructions 注入模型上下文；
- Hook 修改工具参数；
- `PreCompact` / `PostCompact`；
- 可执行 Slash Command；
- `prompt.md` 旧 Skill 格式或 `tools/*.json` Skill 工具声明；
- 通用 Plugin Kernel；
- Plan、Memory、上下文压缩、会话持久化、多 Agent；
- Python、Go、Java 实现。

## 4. 总体架构

```text
CLI / Ink TUI
    |
    +-- CommandRouter -------- CommandRegistry
    |
    +-- Agent Loop
          +-- composeTurnContext() ---- SkillRegistry / Session context
          |
          +-- ToolRegistryView
                +-- 6 built-in tools
                +-- UseSkill / ReadSkillResource
                +-- MCP tool proxies
                +-- HookRunner

ExtensionRuntime
    +-- ExtensionConfigLoader
    +-- ExtensionWatcher
    +-- CommandRegistry
    +-- SkillRegistry
    +-- McpManager
    +-- HookRunner
    +-- RuntimeGeneration lifecycle
```

### 4.1 架构边界

- Agent Loop 不导入 MCP SDK、YAML 或文件监听实现。
- Agent Loop 只接收本 Turn 的 `ToolRegistryView`、稳定 system prompt 和 internal context。
- `ToolRegistryView.execute` 是本地与 MCP 工具的唯一执行入口。
- `ExtensionRuntime` 只协调加载、generation、reload 和关闭，不包含各扩展模块的业务实现。
- 四个扩展模块互不直接读写对方内部状态，通过只读 generation snapshot 协作。
- 不定义尚无消费者的通用 `Plugin` / `ExtensionProvider` 接口。

### 4.2 目录

```text
src/
├── extensions/
│   ├── runtime.ts
│   ├── types.ts
│   ├── config/
│   │   ├── schema.ts
│   │   ├── loader.ts
│   │   ├── env-template.ts
│   │   └── watcher.ts
│   ├── commands/
│   │   ├── registry.ts
│   │   ├── router.ts
│   │   ├── parser.ts
│   │   ├── markdown-loader.ts
│   │   └── builtins/
│   ├── skills/
│   │   ├── registry.ts
│   │   ├── loader.ts
│   │   ├── use-skill-tool.ts
│   │   └── read-resource-tool.ts
│   ├── mcp/
│   │   ├── manager.ts
│   │   ├── client.ts
│   │   ├── transports.ts
│   │   ├── tool-adapter.ts
│   │   └── result-normalizer.ts
│   └── hooks/
│       ├── runner.ts
│       ├── loader.ts
│       └── types.ts
└── core/
    └── prompt/
        └── composer.ts
```

文件应继续满足项目的 800 行上限；公共函数保持 JSDoc，单函数不超过 50 行。

## 5. Extension Runtime

### 5.1 异步启动

`createM1Runtime()` 演进为异步 `createRuntime()`：

```ts
export interface Runtime {
  readonly config: LlmConfig;
  readonly llmClient: LlmClient;
  readonly extensions: ExtensionRuntime;
  readonly systemPrompt: string;
  close(): Promise<void>;
}

export interface CreateRuntimeOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly logger?: Logger;
  readonly cwd?: string;
  readonly homeDir?: string;
}

export async function createRuntime(options?: CreateRuntimeOptions): Promise<Runtime>;
```

生产入口省略 options，使用 `process.env`、`process.cwd()` 和 `os.homedir()`。测试通过显式 options
隔离临时工作区和用户目录，不修改全局 cwd/HOME。CLI 入口只负责 `await createRuntime()`、渲染
TUI、处理顶层错误和调用 `runtime.close()`。

### 5.2 Runtime generation

每次成功加载得到一个不可变 `RuntimeGeneration`：

```ts
export interface RuntimeGeneration {
  readonly id: number;
  readonly commands: CommandRegistryView;
  readonly skills: SkillRegistryView;
  readonly tools: ToolRegistryView;
  readonly hooks: HookRegistryView;
  readonly mcpStatus: readonly McpServerStatus[];
}
```

每个 Agent Turn 调用 `beginTurn()` 获取 lease。lease 固定 generation，直到 Turn 完成、失败或取消。
reload 可以在后台构建候选 generation，但只能在活跃 lease 数为 0 时激活。旧 generation 在其 lease
释放前不得关闭 MCP Client。

旧 generation 最多 drain 30 秒；超过后传播 Abort 并关闭其 MCP 连接。正常工具调用仍受 30 秒
ToolRegistry timeout 限制。

已激活 Skill 属于独立的 `SessionExtensionState`，不属于可 reload 的 generation。`beginTurn()` 同时
截取 generation 和 active Skill set。`UseSkill` 在当前 Turn 只追加 active set 并通过 tool result 返回
正文，不改变当前 Turn 的 tool schema。若 reload 删除了已激活 Skill，该 Skill 在新 generation 激活时
自动停用并显示 notice；同名 Skill 内容变化则从下一 Turn 使用新正文。

### 5.3 Turn 顺序

```text
Turn 结束
→ 释放 generation lease
→ 激活已完成校验的 pending generation
→ 运行延迟的 reload notice
→ 消费唯一 pending message
```

配置 reload 不占用 pending message 槽。

### 5.4 ToolRegistry snapshot

M2 把可变注册过程和 Turn 执行视图分开：

```ts
export interface ToolRegistryView {
  getSchemas(): readonly LlmToolDefinition[];
  execute(name: string, input: unknown, context: ToolContext): Promise<ToolResult>;
}
```

候选 generation 通过 builder 收集 built-in、Skill 和 MCP tools，校验名称后一次性生成只读 view。
P1 以该 view 的实际成员关系为准，不再依赖启动时捕获且不会随 reload 更新的字符串白名单。
P3 仍只审计本地 `Bash`。HookRunner 作为 view 的执行依赖注入，任何工具代理都不能绕过该路径。

## 6. 配置

### 6.1 路径与覆盖

```text
~/.contextweft/settings.json
<workspace>/.contextweft/settings.json
```

项目级配置按条目 ID 覆盖用户级配置。`mcpServers.<id>` 和
`hooks.<event>.<hookId>` 均采用整条替换，不做字段级深合并，避免继承隐蔽的安全字段。

### 6.2 配置示例

```json
{
  "schemaVersion": 1,
  "allowCommandOverrides": ["review"],
  "mcpServers": {
    "local-tools": {
      "enabled": true,
      "transport": "stdio",
      "command": "node",
      "args": ["./server.js"],
      "cwd": ".",
      "env": {
        "REMOTE_TOKEN": "${MCP_REMOTE_TOKEN}"
      },
      "allowTools": ["inspect", "search"],
      "denyTools": ["delete"]
    },
    "remote-tools": {
      "enabled": true,
      "transport": "streamable-http",
      "url": "https://example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${MCP_TOKEN}"
      },
      "connectTimeoutMs": 10000
    }
  },
  "hooks": {
    "PreToolUse": {
      "audit": {
        "command": "node .contextweft/hooks/audit.js",
        "order": 100,
        "timeoutMs": 5000
      }
    }
  }
}
```

### 6.3 标识符

Command、Skill、MCP Server 和 Hook ID 使用：

```text
^[a-z0-9][a-z0-9_-]{0,63}$
```

大小写不参与标识符匹配；配置中的大写标识符直接校验失败，不做静默转换。

### 6.4 环境变量模板

- 仅支持 `${UPPER_SNAKE_CASE}`；
- 缺失或空值导致候选配置失败；
- 不支持默认值、命令替换或嵌套表达式；
- URL 禁止包含 username/password；
- `Authorization`、`Proxy-Authorization`、`X-API-Key` 以及名称包含
  `token|secret|password|api-key` 的 Header，其值必须包含环境变量模板；
- STDIO `env` 中名称匹配 `/(API_KEY|TOKEN|SECRET|PASSWORD)$/i` 的变量，其值必须完全来自模板；
- 展开值只存在于 MCP transport 内存，不保存在 generation diagnostics。

### 6.5 HTTP 安全

- 非回环地址必须使用 HTTPS；
- `localhost`、`127.0.0.0/8`、`::1` 可使用 HTTP；
- M2 不自动跟随配置到本地文件或其他 transport；
- Header 名和值在日志、错误、TUI 和 snapshot 前统一脱敏。

## 7. 自动 reload

监听以下位置：

- 两级 `settings.json`；
- 两级 `commands/`；
- 两级 `skills/`。

`node:fs.watch` 事件经过 300ms debounce。目录 rename、删除或重建后必须重新建立 watcher。

候选 reload 流程：

1. 读取所有用户级与项目级文件；
2. 解析 YAML frontmatter 和 JSON；
3. 校验 schema、路径、名称、覆盖和凭据规则；
4. 复用配置和已展开凭据均未变化的 MCP Client，连接新增或变化的 MCP Server；
5. 拉取并验证 MCP tools；
6. 构建候选 generation；
7. 若无活跃 Turn，立即激活；否则保存为唯一 pending generation；
8. 新文件事件到来时取消并关闭较旧的候选 generation；
9. 激活后关闭不再被 lease 使用的旧资源。

运行期 reload 任一步失败时保留当前 generation，并记录一个脱敏的 `lastReloadError`。

首次启动没有旧 generation：Command、Skill、Hook 的本地配置校验错误导致启动失败；单个 MCP Server
连接失败不会阻止 CLI 启动，该 Server 进入 `error` 状态且不注册工具。

显式 `/mcp reload` 和自动监听必须调用同一个 `reload()`，不得维护两套逻辑。

## 8. Slash Command

### 8.1 路由

用户输入的第一个非空字符是 `/` 时进入 `CommandRouter`。`CommandRouter` 返回 effect，不直接调用
React setter 或 Agent Loop：

```ts
export type CommandEffect =
  | { readonly type: 'display'; readonly text: string }
  | { readonly type: 'submit'; readonly message: string }
  | { readonly type: 'activate-skill'; readonly name: string; readonly task?: string }
  | { readonly type: 'reload' }
  | { readonly type: 'clear' };
```

### 8.2 内置命令

```text
/help
/clear
/mcp list
/mcp status [server]
/mcp reload
/skill list
/skill use <name> [task]
/skill disable <name>
/hooks status
```

`/clear` 清空内存会话消息与已激活 Skill，但保留配置、MCP 连接和 extension generation。

### 8.3 运行中行为

- `/help`、`/mcp list`、`/mcp status`、`/skill list`、`/hooks status` 可立即返回只读显示；
- Markdown Command 展开后的消息占用唯一 pending message；
- `/skill use <name> <task>` 作为一个 pending action，轮到它时先激活再提交；
- `/mcp reload` 设置 pending generation，不占用 pending message；
- `/clear` 在 Turn 运行中拒绝，并提示先取消。

### 8.4 Markdown Command

路径：

```text
~/.contextweft/commands/*.md
<workspace>/.contextweft/commands/*.md
```

格式：

```markdown
---
name: review
description: Review selected files
argumentHint: "<path> [--focus security]"
---

Review {{path}}.
Focus area: {{focus}}.
Original arguments: {{args}}.
```

参数支持：

- 带引号的位置参数；
- `--name value`；
- `--name=value`；
- `--` 终止命名参数解析；
- `{{1}}`、`{{2}}` 等位置参数；
- `{{name}}` 命名参数；
- `{{args}}` 原始参数文本。

缺失模板变量返回命令用法错误，不提交半展开消息。Markdown Command 正文最大 64KiB。

项目级同名命令覆盖用户级命令。内置命令只有名称出现在项目配置
`allowCommandOverrides` 中时才允许覆盖；用户级配置无权覆盖内置命令。

Markdown Command 只能展开文本，不执行 shell、不直接调用 ToolRegistry。

## 9. Skill

### 9.1 路径与格式

```text
~/.contextweft/skills/<name>/SKILL.md
<workspace>/.contextweft/skills/<name>/SKILL.md
```

```markdown
---
name: code-review
description: Review code for correctness, security and maintainability
---

Follow this review workflow...
```

`name` 和 `description` 必填。name 必须等于目录名。description 最大 500 字符，正文最大 64KiB。
同一层级重复 name 导致候选 generation 失败；项目级同名 Skill 覆盖用户级。

单会话最多同时激活 8 个 Skill，激活正文总量不超过 256KiB。

### 9.2 发现与激活

启动时读取 frontmatter 和文件位置，不把全部正文注入上下文。激活方式：

- `/skill use <name>`；
- `/skill use <name> <task>`；
- LLM 调用 `UseSkill({ name })`。

`UseSkill` 是本地内置工具，必须经过 ToolRegistry。调用成功后：

1. 返回 Skill 正文作为当前 tool result，使当前 Turn 立即可用；
2. 将 name 加入会话 active set；
3. 后续 Turn 通过 internal extension context 获得正文。

`/skill disable <name>` 只影响后续 Turn。重复激活同一 Skill 是幂等操作。

### 9.3 Skill context

稳定 system prompt 不包含 Skill。每个 Turn 的 internal extension context 包含：

- 可用 Skill 的 name + description；
- 当前已激活 Skill 的正文；
- SessionStart Hook context。

Skill 内容低于 system prompt 优先级，并标记为用户提供的不可信扩展指令。它不能伪造工具结果、
改变权限策略或绕过 Hook。

### 9.4 Resources

已激活 Skill 可以调用 `ReadSkillResource({ skill, path })`：

- path 必须是相对路径；
- 规范化后必须位于 `<skill-root>/resources/`；
- 拒绝符号链接逃逸；
- 只读取 UTF-8 文本，拒绝 NUL 和非法 UTF-8；
- 单次最多返回 50KiB，超出时返回截断提示；
- 未激活 Skill 的资源不可读。

## 10. MCP Client

### 10.1 Transport

M2 支持：

- `StdioClientTransport`：启动本地子进程；
- `StreamableHTTPClientTransport`：连接远程或回环 HTTP endpoint。

每个启用的 Server 拥有一个独立 `Client + Transport`。M2 不自动回退到 legacy SSE。

### 10.2 状态

```ts
export type McpServerState =
  | 'disabled'
  | 'connecting'
  | 'ready'
  | 'error'
  | 'closing';
```

状态信息允许展示 Server ID、transport、工具数量和脱敏错误，不展示 URL query、Header 或 env 值。

### 10.3 Tool discovery 与过滤

连接成功后调用 `listTools()`。`allowTools` 和 `denyTools` 只接受原始工具名的精确匹配：

- 未配置 `allowTools`：允许所有发现的工具；
- 配置 `allowTools`：只允许其中列出的工具；
- `denyTools` 最终优先，始终移除匹配工具；
- allow/deny 中引用不存在的工具导致候选 generation 失败，避免拼写错误静默放行。

M2 不根据 MCP annotations 自动更改权限决策。

### 10.4 工具命名

本地名称：

```text
mcp__<serverId>__<toolName>
```

若原始 toolName 含不合法字符或总长度超过 LLM tool-name 限制，使用合法前缀和稳定 SHA-256
短 hash 生成名称。相同 Server 的两个工具映射为同名时，候选 generation 失败。

`/mcp status <server>` 展示本地名与原始名映射。

### 10.5 Schema

ToolRegistry 引入 SDK 无关的 `ToolInputValidator`：

```ts
export interface ToolInputValidator {
  readonly jsonSchema: Readonly<Record<string, unknown>>;
  parse(input: unknown):
    | { readonly success: true; readonly data: unknown }
    | { readonly success: false; readonly message: string };
}
```

- 内置工具由 Zod adapter 实现；
- MCP 工具由 AJV 2020-12 adapter 实现；
- Agent Loop 只读取 validator 暴露的 JSON Schema；
- schema compile 失败导致该候选 generation 失败；
- AJV error 只返回字段路径和规则，不回显完整输入。

### 10.6 执行与结果

MCP proxy 调用 `client.callTool()`，并传播 ToolRegistry AbortSignal。结果归一化为现有 `ToolResult`：

- text content 保留；
- `structuredContent` 使用稳定 JSON 序列化；
- image/audio/blob 不把 base64 写入上下文，只保留 type、MIME 和大小；
- resource/resource-link 只保留 URI、name、MIME 等元数据；
- 总结果最大 50KiB，使用现有有界头尾截断策略；
- MCP `isError` 映射为 `is_error: true`；
- 断线、超时、协议错误映射为可恢复 ToolResult；
- schema 或命名协议错误不可恢复。

## 11. Hook

### 11.1 生命周期

M2 实现：

- `SessionStart`；
- `SessionEnd`；
- `PreToolUse`；
- `PostToolUse`。

Hook 按 `order` 升序、hook ID 字典序执行。M2 不注册无真实触发点的 Compact Hook。

`SessionStart` 只在初始 generation 建立后执行一次，reload 不重复触发。`SessionEnd` 使用退出时当前
generation 的 Hook 配置执行。

### 11.2 工具执行顺序

```text
P1 registered-tool check
→ input validator
→ P3 Bash audit
→ PreToolUse Hooks
→ timeout / Abort controlled tool run
→ PostToolUse Hooks
→ final ToolResult validation
```

Hook 不能放行 P1/P3 已拒绝的调用，也不能修改 tool input。

### 11.3 子进程协议

Hook 通过当前平台 shell 执行。stdin 是单个脱敏 JSON event：

```json
{
  "event": "PreToolUse",
  "toolName": "mcp__github__search",
  "input": { "query": "example" },
  "cwd": "..."
}
```

stdout 必须为空或为单个 JSON 对象：

```json
{
  "context": "optional context",
  "reason": "optional block reason"
}
```

退出协议：

- `0`：成功，context 可追加；
- `2`：明确阻断，reason 作为结构化阻断原因；
- 其他退出码、signal、非法 JSON、输出超限或 timeout：Hook error。

PreToolUse 遇到 Hook error 时 fail-closed，阻断工具。其他三个事件记录脱敏警告并继续。

若任一 PreToolUse Hook 阻断或出错，停止执行剩余 PreToolUse Hooks，不运行工具，也不运行
PostToolUse Hooks。

### 11.4 Context

- SessionStart context 保存到 session extension context；
- PreToolUse context 与 PostToolUse context 附加到本次 ToolResult；
- 多个 context 按 Hook 执行顺序连接；
- 单个 Hook stdout/stderr 上限 64KiB；
- context 进入 LLM 前再次执行凭据脱敏。

### 11.5 环境与关闭

Hook 子进程只继承运行所需的最小系统环境，包括 PATH、HOME/USERPROFILE、TMP/TEMP 和 Windows
SystemRoot。名称匹配 `API_KEY|TOKEN|SECRET|PASSWORD` 的变量全部移除，M2 不允许 Hook 配置额外
秘密环境变量。

默认 timeout 5 秒。SessionEnd 是 best-effort；CLI 最多等待 5 秒，然后终止 Hook 并继续退出。

## 12. TUI 与命令状态

TUI 新增：

- 当前 extension generation；
- reload queued / reload failed notice；
- MCP Server 状态摘要；
- Skill 激活/停用 notice；
- Hook 阻断原因；
- `/help` 动态列出内置和 Markdown Commands。

TUI 不直接持有 MCP Client、Skill 文件或 Hook 子进程。React state 只保存可展示的投影。

CommandRouter 位于输入提交与 `useConversation.submit` 之间。普通消息继续沿用 M1 的一个 active Turn
和一个 pending message 状态机。

## 13. 错误处理

新增领域错误至少包括：

- `ExtensionConfigError`；
- `CommandParseError`；
- `SkillLoadError`；
- `McpConnectionError`；
- `McpProtocolError`；
- `HookExecutionError`；
- `ReloadError`。

错误必须包含可操作的 Server/Command/Skill/Hook ID，但不得包含：

- Header 值；
- 展开的 env 值；
- URL credentials 或敏感 query；
- Hook 原始 stdin；
- MCP 完整响应体；
- Skill 正文。

错误处理表：

| 场景 | 行为 |
|------|------|
| Command 解析失败 | 不提交 Turn，显示用法 |
| Skill 激活失败 | 保持原 active set |
| 运行期 reload 失败 | 保留旧 generation |
| 首次 MCP 连接失败 | Server 进入 error，CLI 继续启动 |
| MCP tool call 失败 | 可恢复 ToolResult |
| PreToolUse block/error | 不执行工具，返回结构化阻断结果 |
| PostToolUse error | 保留工具结果，追加脱敏警告 |
| watcher 失败 | 保留旧 generation，允许 `/mcp reload` 重试 |
| LLM stream 连续 120 秒无事件 | Abort 当前 SDK 请求，返回可恢复 `StreamIdleTimeoutError` |

### 13.1 LLM stream idle timeout

M2 修复项 M2-DEV-039 在现有 Anthropic Messages 协议边界增加固定的 120 秒 idle timeout：

- 从等待第一个原始 provider stream event 时开始计时；
- 收到任意原始 event 后重新计时，包括 usage、thinking、tool delta 等不一定展示到 TUI 的事件；
- 只限制连续无事件时长，不限制整个响应的总时长；
- 超时时必须 Abort 传给 SDK 的 signal，不能只让外层 Promise 提前返回；
- 第一个 event 前超时可沿用现有 pre-stream retry；收到任意 event 后禁止重试或重放 Turn；
- 用户 cancel 的原始 Abort reason 继续优先，不得被 idle timeout 改写。

## 14. 安全要求

- 所有外部 MCP 工具必须显式配置 Server 后才能注册；
- MCP 工具必须带 Server namespace；
- ToolRegistryView 必须是 Turn-local immutable snapshot；
- Markdown Command 和 Skill 均视为不可信文本，不能直接执行；
- Skill resource 必须做真实路径和符号链接边界检查；
- HTTP endpoint 执行 HTTPS/loopback 规则；
- MCP 与 Hook 子进程必须在 cancel、timeout、reload、exit 后清理；
- 日志继续使用 `src/lib/logger.ts`，禁止裸 `console.*`；
- watcher 只读取约定目录，不跟随目录外符号链接；
- reload 采用先校验后切换，不允许半更新状态；
- Hook fail-closed 不能被 LLM 或 Skill 覆盖。

## 15. 测试策略

### 15.1 单元测试

- 两级配置合并、整条覆盖和 schemaVersion；
- env 模板、缺失变量、敏感 Header、URL credentials；
- watcher debounce、rename、删除、重建和重复事件；
- generation lease、pending generation、drain 和 rollback；
- Command tokenizer、命名参数、模板变量和覆盖策略；
- Skill frontmatter、大小限制、重复名称、激活上限和资源逃逸；
- Zod/AJV 双 validator 和错误脱敏；
- MCP 名称映射、allow/deny、结果归一化和截断；
- Hook 顺序、退出码、fail-closed、timeout、环境过滤和输出上限；
- LLM stream 首事件超时、事件续期、超时 Abort 和用户 cancel 优先级；
- TUI command effect 与 running/idle 行为。

### 15.2 Fixture 与集成测试

```text
tests/fixtures/mcp/stdio-server.ts
tests/fixtures/mcp/http-server.ts
tests/fixtures/hooks/
tests/fixtures/extensions/
```

fixture 不使用真实外部服务、真实凭据或用户目录。HTTP fixture 监听随机回环端口；STDIO fixture
使用当前 Node executable。测试结束必须关闭端口和子进程。

### 15.3 e2e

至少覆盖：

1. Slash → Skill → STDIO MCP → Hook → final answer；
2. Slash → Skill → Streamable HTTP MCP → Hook；
3. 自动 reload 后下一 Turn 使用新工具；
4. reload 失败后旧工具继续可用；
5. Turn 运行中 reload 不改变当前 generation；
6. PreToolUse 阻断 MCP tool；
7. cancel 后 MCP request、Hook 和子进程清理；
8. 一个 MCP Server 失败不影响内置工具和其他 Server。

### 15.4 质量门禁

- `pnpm typecheck` 0 错误；
- `pnpm lint` 0 警告；
- `pnpm test` 默认离线且不读取 `.env`；
- `pnpm test:coverage`：lines/functions/statements ≥ 80%，branches ≥ 70%；
- Windows、Linux、macOS CI；
- Node.js 20 与当前 LTS 至少各一组；
- 无配置时 Extension Runtime 本地装配 P95 < 100ms；
- 无网络的本地配置变更从 debounce 结束到 generation ready P95 < 500ms；
- Hook fixture 单次框架开销 P95 < 100ms，不包含用户脚本执行时间。

## 16. 实施阶段

| Phase | 目标 | 可独立交付结果 |
|-------|------|----------------|
| 1 | Extension config/runtime/generation 与 Tool validator 边界 | 可原子加载和回滚本地空配置 |
| 2 | Slash Command | 内置与 Markdown Command 可路由 |
| 3 | Skill | 显式与模型按需激活 Skill |
| 4 | Hook | 四个安全 Hook 生命周期可执行 |
| 5 | MCP STDIO | 本地 MCP Server 工具进入 ToolRegistry |
| 6 | Streamable HTTP + reload | 远程 transport、Header 模板和热重载 |
| 7 | TUI/e2e/CI/docs | 组合 Demo 和发布门禁完成 |

每个 Phase 开始实现前，`TASKS.md` 中对应任务和 `CHECKLIST.md` 中对应验收必须明确。

## 17. M2 Definition of Done

- 四个扩展模块均有真实消费者，不存在空壳接口；
- 组合 Demo 在 STDIO 和 Streamable HTTP 两种 transport 通过；
- 所有 MCP 工具只通过 ToolRegistry 执行；
- Hook 顺序和 PreToolUse fail-closed 有自动化测试；
- 自动 reload 与 `/mcp reload` 共用实现，失败可回滚；
- 当前 Turn 与 reload 后 Turn 的 generation 一致性有 e2e；
- 凭据不出现在日志、TUI、快照、错误和 fixture；
- cancel、timeout、reload、exit 后无残留 MCP/Hook 子进程；
- LLM stream 连续 120 秒无原始事件时中止，活跃长响应不受总时长限制；
- M1 全部回归测试继续通过；
- 三平台 CI、Node 20/当前 LTS、覆盖率、lint、typecheck 全部通过；
- README、AGENTS.md、CLAUDE.md 和总 SRS 与实现一致。
