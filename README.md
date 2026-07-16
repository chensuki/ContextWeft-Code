# ContextWeftCode

ContextWeftCode 是一个使用 TypeScript 编写的终端编程 Agent。M1 支持通过 Anthropic
Messages 协议接入 Anthropic、GLM、DeepSeek 或 MiniMax，并允许模型调用 6 个本地编程工具。

## 安装

要求 Node.js 20+ 和 pnpm。Windows 还必须安装 Git for Windows，并确保 `Git\cmd` 在
`PATH` 中；Bash 工具会显式使用 Git Bash，不会回退到 cmd、PowerShell 或 WSL。Hook 仍按
M2 SPEC 使用当前平台 shell。

```bash
pnpm install
```

## 配置

应用默认读取启动进程的环境变量：

```bash
LLM_PROVIDER=anthropic
LLM_MODEL=<model-id>
LLM_API_KEY=<api-key>
pnpm dev
```

`LLM_PROVIDER` 可选 `anthropic`、`glm`、`deepseek` 或 `minimax`。四者都通过
Anthropic Messages 协议接入；`LLM_MODEL` 必须填写所选厂商提供的明确模型 ID，项目不会猜测默认模型。
需要代理、国际站或兼容网关时，可额外设置 `LLM_BASE_URL`。

也可以复制 `.env.example` 为被 Git 忽略的 `.env`，然后使用 `pnpm dev:env`。应用不会创建、
修改或输出 `.env`。

## 开发命令

```bash
pnpm test
pnpm test:coverage
pnpm lint
pnpm typecheck
pnpm performance:local
pnpm performance:extensions
```

`performance:local` 会先预热 5 次，再采集 30 次并计算 nearest-rank P95。真实 API 首 token
测试不会默认运行；确认可产生 API 调用费用后，可执行
`pnpm performance:local -- --real-api`。报告中的 `runtimeAssembly` 只衡量运行时装配，不冒充交互式
TUI 冷启动；后者必须在真实 TTY 中单独验收。

`performance:extensions` 衡量 M2 扩展运行时的三个本地离线场景（SPEC §15.4）：无配置
Extension Runtime 装配 P95、debounce 后的本地 generation build P95，以及 no-op Hook 框架开销
P95。所有指标均排除 MCP 网络连接。脚本会在 P95 超阈值时把实际值写入 stderr，但不改变退出码。

## M1 架构

```text
用户输入 -> Ink TUI -> Agent Loop -> LlmClient -> AnthropicProtocolAdapter -> 当前 Provider
                         |
                         +-> ToolRegistry -> P1/P3 权限 -> 6 个内置工具 -> 本地工作区
```

Agent Loop 只认识统一的 `LlmClient`，不知道当前厂商。Provider Profile 负责端点和认证差异，
ToolRegistry 则统一完成 schema 校验、权限检查、超时和结构化错误处理。
LLM 连续 120 秒没有任何原始 stream event 时会中止当前请求；任一 event 都会重置计时，
因此持续有活动的长响应不会因总时长被截断。

## M2 扩展运行时

M2 在 M1 闭环上增加了四类可配置扩展：Slash Command、`SKILL.md`、MCP Client
（STDIO + Streamable HTTP）和安全生命周期 Hook。修改扩展配置或文件后，下一 Turn 自动使用新
generation，无需重启 CLI。所有 MCP 工具继续只通过 ToolRegistry 执行。详见
`docs/M2/SPEC.md`。

### 配置文件

扩展配置分两级（项目级整条覆盖用户级，不做安全字段深合并）：

```text
~/.contextweft/settings.json          ← 用户级
<workspace>/.contextweft/settings.json ← 项目级
<workspace>/.contextweft/commands/*.md
<workspace>/.contextweft/skills/<name>/SKILL.md
```

应用只读取这些文件，从不创建或修改它们。`settings.json` 示例：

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
      "env": { "REMOTE_TOKEN": "${MCP_REMOTE_TOKEN}" },
      "allowTools": ["inspect", "search"],
      "denyTools": ["delete"]
    }
  },
  "hooks": {
    "PreToolUse": {
      "audit": { "command": "node .contextweft/hooks/audit.js", "order": 100 }
    }
  }
}
```

> **注意**：MCP Server 使用 `"transport"` 字段（值为 `"stdio"` 或 `"streamable-http"`）区分
> 传输方式。部分 MCP 文档（如 GLM 官网）使用 `"type": "http"`，需要改为
> `"transport": "streamable-http"` 才能通过本项目配置校验。

### 环境变量与凭据

STDIO 的 `env` 和 HTTP 的 `headers` 中，凡是 `Authorization`、`Proxy-Authorization`、
`X-API-Key`，以及名称含 `token|secret|password|api-key` 的字段，其值**只能**写成
`${UPPER_SNAKE_CASE}` 环境变量引用。缺失、空值或明文值都会让候选配置失败。展开后的值只存在于
MCP transport 内存，不进入 generation 诊断、日志、TUI 或快照。

```json
"headers": { "Authorization": "Bearer ${MCP_TOKEN}" }
"env": { "REMOTE_TOKEN": "${MCP_REMOTE_TOKEN}" }
```

URL 不允许包含 username/password。非回环地址必须使用 HTTPS；`localhost`、`127.0.0.0/8`、
`::1` 可使用 HTTP。

### Slash Command

以 `/` 开头的输入进入 CommandRouter。支持位置参数、`--name value`、`--name=value`、引号和
`--`。内置命令：`/help`、`/mcp list|status|reload`、`/skill list|use|disable`、
`/hooks status`、`/clear`。Markdown Command 放在 `commands/<name>.md`，frontmatter 声明
description，正文模板支持 `{{1}}`、`{{name}}`、`{{args}}`，不执行 shell 或动态 import。

### Skill

Skill 以 `SKILL.md` 形式放在 `skills/<name>/`，目录名必须等于 frontmatter name。启动时只注入
name/description 摘要；用 `/skill use <name>` 或 `UseSkill` 工具按需激活后，正文才进入后续 Turn
的 internal context。最多 8 个 active Skills，总正文 ≤ 256KiB。`ReadSkillResource` 只能读取
active Skill 的 `resources/` 子目录。

### Hook

四类生命周期 Hook：`SessionStart`、`SessionEnd`、`PreToolUse`、`PostToolUse`。Hook 通过平台
shell 启动，stdin 收到一个脱敏 JSON event，stdout 返回 JSON，exit 0 放行、exit 2 阻断。
PreToolUse 阻断或出错时 fail-closed，工具不执行。Hook 子进程读取不到 `API_KEY/TOKEN/SECRET/
PASSWORD` 类环境变量；stdout/stderr 各限制 64KiB；默认 5 秒超时。

### 热重载（reload）

`node:fs.watch` 监听两级 settings、commands、skills 路径，300ms debounce 合并重复事件。
`/mcp reload` 与自动监听调用同一个实现。reload 构建候选 generation：仅当配置和已展开凭据指纹均
未变时才复用 MCP Client。当前 Turn 始终使用其 lease 固定的 generation；reload 在 lease 释放
后才激活新 generation。候选 reload 任一步失败时保留当前 generation 并记录脱敏
`lastReloadError`。

### 组合 Demo

M2 验收要求跑通以下闭环（分别用 STDIO 和 Streamable HTTP fixture）：

1. `/skill use mcp-review 检查示例项目`
2. CommandRouter 激活 `mcp-review` Skill 并提交任务
3. Agent 按 Skill 指令调用 `mcp__demo__inspect`
4. PreToolUse Hook 审计并放行
5. MCP Server 返回结构化结果
6. PostToolUse Hook 追加审计 context
7. LLM 输出最终回答
8. 修改任一扩展配置后，下一 Turn 使用新 generation

端到端测试见 `tests/e2e/m2-extension-demo.test.ts`，fixture 全程离线，不访问真实 API 或网络。

### 故障排查

- **MCP Server 一直 `connecting`**：检查 command/args 是否可执行、`connectTimeoutMs`（默认
  10 秒）。单个 Server 失败只影响该 Server，不阻止其他工具。
- **`/mcp status` 显示 `error`**：状态只展示脱敏原因；查看 stderr 日志（`LOG_LEVEL=debug`）获取
  更多线索，凭据不会出现在日志中。
- **reload 后工具没变**：确认没有活跃 Turn 占用 lease；运行中的 Turn 会等到结束后才切换。
- **Hook 总是 fail-closed**：检查 Hook 退出码（0 放行、2 阻断）和 stdout 是否为单个 JSON 对象。
- **配置改了不生效**：确认文件在监听路径内（两级 `.contextweft/`），且 ID 匹配
  `^[a-z0-9][a-z0-9_-]{0,63}$`。

## 使用

运行 `pnpm dev` 后，在终端输入自然语言任务。Enter 提交，Ctrl+O 插入换行，任务运行中按
Ctrl+C 可取消。

## Demo

下面是代表性的 M1 终端流程；仓库中的端到端测试还会真实创建并读回临时文件，验证同一闭环。

![ContextWeftCode M1 终端演示](docs/assets/m1-demo.svg)

建议首次运行依次输入：

1. `读 README.md 并总结项目`
2. `创建 hello.txt，内容是 hello world`
3. `读取 hello.txt，确认内容`

工具执行中仍可编辑下一条输入；首次提交会进入 pending 队列。Ctrl+O 插入换行，运行中
Ctrl+C 取消当前 Turn，空闲时 Ctrl+C 显示会话摘要并退出。
