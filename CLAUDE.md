# ContextWeftCode Agent — 项目指令(CLAUDE.md)

> 本文件是 Claude Code / Cursor / Codex 等 AI 编码工具的**项目级系统指令**。
> 启动时自动加载,优先级高于默认行为。

## 1. 项目一句话

CLI Coding Agent,模仿 Claude Code,TypeScript 实现,带 6 大编程工具 + Agent Loop + 5 层权限。

## 2. 当前阶段

**M2 Extension Runtime** — 在 M1 闭环上增加 Slash Command、`SKILL.md`、MCP Client
(STDIO + Streamable HTTP)和安全 Hook;生产实现与本地门禁已完成，三平台 CI 验收待完成。

详细范围:`docs/M2/SPEC.md` · 任务拆分:`docs/M2/TASKS.md` · 验收清单:`docs/M2/CHECKLIST.md`

完整 SRS:`docs/ContextWeftCode-need.md`

## 3. 技术栈(锁定,不要替换)

| 类别 | 选型 |
|------|------|
| 运行时 | Node.js 20+ (LTS) |
| 语言 | TypeScript 5+ |
| 包管理 | pnpm |
| LLM 协议 / SDK | Anthropic Messages / `@anthropic-ai/sdk`(Anthropic、GLM、DeepSeek、MiniMax) |
| TUI | `react` + `ink` + `ink-spinner` + `ink-text-input` |
| 类型 | `@types/node` + `@types/react` |
| Schema / JSON Schema | `zod` + `zod-to-json-schema` |
| MCP Client | `@modelcontextprotocol/sdk` v1.x（STDIO + Streamable HTTP） |
| MCP JSON Schema | `ajv`（2020-12） |
| Markdown frontmatter | `yaml` |
| 文件匹配 | `fast-glob` |
| 子进程 | `node:child_process` |
| 测试 | `vitest` + `@vitest/coverage-v8`;TUI 组件测试用 `ink-testing-library` + `jsdom`(`.tsx` 测试文件顶部用 `// @vitest-environment jsdom`) |
| Linter / Formatter | `biome`(一套搞定) |
| 开发态执行 | `tsx` |
| 打包 | `esbuild`(后期引入) |

Windows 运行 `Bash` 工具还要求安装 Git for Windows，并让 `Git\cmd` 可从 `PATH` 发现；
该工具显式使用 Git Bash，不回退到 cmd、PowerShell 或 WSL。Hook 仍按当前平台 shell 执行。

## 4. 目录结构

```
ContextWeftCode/
├── CLAUDE.md                         ← 本文件
├── .github/workflows/ci.yml          ← 三平台 CI(os × node matrix + coverage job)
├── package.json
├── tsconfig.json
├── biome.json
├── .env.example
├── .gitignore
├── README.md
├── docs/
│   ├── ContextWeftCode-need.md        ← 完整 SRS(FR-001 ~ FR-015)
│   ├── M1/
│   │   ├── SPEC.md                   ← M1 详细规格
│   │   ├── TASKS.md                  ← M1 任务拆分
│   │   └── CHECKLIST.md              ← M1 验收清单
│   └── M2/
│       ├── SPEC.md                   ← M2 扩展运行时规格
│       ├── TASKS.md                  ← M2 任务拆分
│       └── CHECKLIST.md              ← M2 验收清单
├── src/
│   ├── index.ts                      ← CLI 入口(仅装配 + 渲染,不含业务)
│   ├── bootstrap.ts                  ← createRuntime(async):LLM + ExtensionRuntime + SessionStart
│   ├── core/
│   │   ├── types.ts                  ← 共享 ContentBlock / Message 类型(含 opaque_llm)
│   │   ├── agent-loop/               ← FR-003 Agent Loop(loop.ts 只依赖 LlmClient)
│   │   ├── prompt/                   ← system-prompt(稳定)+ composer(extension context)
│   │   └── tool-registry/            ← schema(Zod/AJV)+ 权限 + Hook + 超时 + 输出校验 + 不可变 view
│   ├── extensions/                   ← M2:config/commands/skills/hooks/mcp/runtime
│   ├── tools/                        ← FR-002 6 大工具 + _utils/path-utils/text-utils/index
│   ├── llm/                          ← LlmClient + AnthropicProtocolAdapter + providers + retry + config
│   ├── tui/                          ← FR-001 TUI(react/ink):app.tsx + components/ + hooks/ + runner.ts
│   ├── permissions/                  ← FR-008 P1(p1-whitelist)+ P3(p3-bash-audit)
│   └── lib/logger.ts                 ← 统一日志 + 凭据脱敏(stderr JSON-lines)
├── tests/                            ← vitest,**/*.test.ts;fixtures/{llm,mcp,hooks,extensions}
│   ├── core/  tools/  llm/  permissions/  tui/  lib/  extensions/  performance/  e2e/
└── test/                             ← ⚠ 运行时由 e2e demo 生成,非受控源码,勿手改
```

## 5. 编码规范(强制)

- 函数 ≤ 50 行,文件 ≤ 800 行
- 命名:`camelCase` 变量函数,`PascalCase` 类型/类,`UPPER_SNAKE_CASE` 常量
- **不可变性**:禁止修改入参对象,必须返回新对象
- **错误处理**:始终 try/catch,业务错误用自定义 Error 子类
- **日志**:`src/lib/logger.ts` 统一封装,禁止裸 `console.log`
- **注释**:公共函数必须 JSDoc,关键逻辑解释 why(不解释 what)
- **测试**:核心模块必须单测,目标覆盖率 ≥ 80%(见 NFR-M-2);vitest 阈值见 `vitest.config.ts`(lines/functions/statements ≥ 80,branches ≥ 70)

### TypeScript / ESM 约定(强制)

- **必须显式写 `.js` 扩展名做相对/绝对 import**:`module:NodeNext` 编译产物按 ESM 解析,`import { x } from './foo.js'` 指向源码 `foo.ts`。漏写扩展名会在 `tsc --noEmit` 报错。
- `tsconfig` 开启 `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`:可选属性必须用条件展开(`...(x !== undefined ? { x } : {})`),禁止用 `undefined` 占位。
- `react-jsx` 模式,`.tsx` 文件**不要**手写 `import React`;JSX 全局可用。
- biome lint 把 `noConsole` 和 `noExplicitAny` 设为 `error`:**禁止裸 `console.*`**(必须走 `src/lib/logger.ts`),**禁止 `any`**(用 `unknown` + 类型守卫)。
- 格式:2 空格缩进、行宽 100、单引号、必须分号(biome `format` 已锁定,不要手调)。

### M1 已建立的工程边界(M2 继续遵守)

- system prompt 只放稳定规则;cwd / platform 等动态事实必须放 runtime context message
- 工具 schema 只通过 Function Calling tools 参数提交,禁止复制进 prompt
- 单会话最多一个活跃 Agent Turn + 一条 pending message
- LLM 只允许在首个流事件前自动重试;流开始后禁止重放 Turn 或已执行工具
- LLM 连续 120 秒无原始 stream event 时 Abort SDK 请求;任一 event 重置计时;见过任一原始
  event 后的 idle timeout 不得重试
- WriteFile / EditFile / Bash 按非幂等操作处理,不得自动重试
- Bash 子进程环境必须移除 API Key、token、secret、password 类敏感变量
- 预留通过已有真实边界扩展,禁止为空壳 Prompt Cache / ContextManager / SessionStore 提前建模块
- M1 只实现 Anthropic Messages 协议,通过 `ProviderProfile` 支持 `anthropic` / `glm` / `deepseek` / `minimax`;不实现 OpenAI-compatible adapter
- 每次启动只激活一个 Provider 和一个显式模型;Agent Loop 只依赖 `LlmClient`,不得读取 Provider 或导入厂商 SDK
- 模型返回但 TUI 不展示的 thinking / signature 内容块必须作为 opaque block 原样往返,不得写入日志或普通快照

## 6. Spec 工作流(强制)

任何模块开工前必须**三件套齐全**:

- `spec.md` — 模块规格
- `tasks.md` — 任务拆分
- `checklist.md` — 验收清单

放 `docs/<module>/` 下。三件套未完成前不允许写代码。

## 7. 禁止项(红线)

- 禁止硬编码 API Key / 任何 secret(应用只允许读 `process.env`;本地 `.env` 仅可作为被 git 忽略的开发态注入方式)
- 禁止 Bash 工具执行 `rm -rf /` / `sudo` / `curl | sh` / `:(){ :|:& };:` 等危险模式(FR-008 P3)
- 禁止在 `src/` 外写代码(例外:`CLAUDE.md` / `docs/` / `tests/`)
- 禁止提交 `.env` / `node_modules/` / `dist/`
- 禁止修改 `package.json` 依赖而不更新 `docs/` 说明
- 禁止引入新的运行时依赖未在 CLAUDE.md 技术栈节登记

## 8. 常用命令

```bash
pnpm install                  # 安装依赖
pnpm dev                      # 启动 TUI(开发态,从 process.env 读配置)
pnpm dev:env                  # 启动 TUI 并从 .env 注入(node --env-file,不提交 .env)
pnpm test                     # vitest run(全部 *.test.ts / *.test.tsx,离线,skip 真实 API)
pnpm test:coverage            # 覆盖率报告(v8;阈值 lines/funcs/stmts ≥80)
pnpm test:integration         # 用 .env 注入密钥跑真实 API 集成(产生费用,默认 test 跳过)
pnpm lint                     # biome lint(仅 src/tests/配置文件,不含根目录)
pnpm format                   # biome format --write .
pnpm typecheck                # tsc --noEmit
pnpm performance:local        # M1 runtime 装配 P95;加 `-- --real-api` 才打真实 API
pnpm performance:extensions   # M2 扩展运行时 P95(装配 / generation build / no-op Hook)
```

> 跑单测聚焦:`pnpm test <路径或文件名>`,如 `pnpm test src/core/agent-loop`。

## 9. 环境变量

| 变量 | 必填 | 说明 |
|------|------|------|
| `LLM_PROVIDER` | 是 | `anthropic` / `glm` / `deepseek` / `minimax`;每次启动选择一个 |
| `LLM_MODEL` | 是 | 当前 Provider 的明确模型 ID;项目不提供默认模型 |
| `LLM_API_KEY` | 是 | 当前 Provider 的凭据;只允许从 `process.env` 读取 |
| `LLM_BASE_URL` | 否 | 覆盖 Provider 默认端点,用于国际站、本地代理或兼容网关 |
| `LOG_LEVEL` | 否 | `debug` / `info` / `warn` / `error`,默认 `info` |

`LLM_BASE_URL` 省略时由 Provider Profile 提供默认值。应用不得读取 `CLAUDE_MODEL` 或厂商专属 API Key 变量作为配置回退。

## 10. Spec 文档引用

- 项目整体需求: `docs/ContextWeftCode-need.md`(SRS,11 章 + 2 附录)
- M1 MVP 规格: `docs/M1/SPEC.md`
- M1 任务拆分: `docs/M1/TASKS.md`
- M1 验收清单: `docs/M1/CHECKLIST.md`
- M2 扩展运行时规格: `docs/M2/SPEC.md`
- M2 任务拆分: `docs/M2/TASKS.md`
- M2 验收清单: `docs/M2/CHECKLIST.md`

## 11. 架构边界(改代码前必读)

- **启动链**:`src/index.ts` → `createRuntime`(`bootstrap.ts`,**async**)→ `renderApp`(`tui/index.ts`)。`index.ts` 只装配、不写业务逻辑。`createRuntime` 先构造 LLM,再构造 `ExtensionRuntime`,运行一次 SessionStart 后返回 `Runtime`。本地 LLM 配置错误 fail-fast;单个 MCP 连接失败只形成 `error` 状态。`createM1Runtime` 仅作 M1 测试兼容 helper 保留,生产不再使用。
- **Agent Loop 解耦**:`runAgentTurn`(`core/agent-loop/loop.ts`)只依赖 `LlmClient` 接口,**不导入** `@anthropic-ai/sdk`、不读 Provider/Profile、不导入 MCP SDK/YAML/AJV。Provider 差异全收敛在 `src/llm/`(factory → AnthropicProtocolAdapter + providers + retry)。
- **不可变 ToolRegistryView**:`ToolRegistryBuilder.build()` 返回复制 Map 的不可变 view;每个 Agent Turn 通过 `TurnLease` 获取固定 generation 的 view,旧 view 看不到新 generation 增减的工具。P1 以当前 view 实际成员为准。
- **generation lease**:`ExtensionRuntime.beginTurn()` 返回 `TurnLease`,整轮 schemas、MCP Client、Hook 配置保持同一 generation;`release()` 后 pending generation 才激活。最大 drain 30 秒。
- **唯一 Tool 执行路径**:`ToolRegistryView.execute` 依次做 P1 权限 → input schema 校验(Zod 内置 / AJV MCP)→ Pre Hook → 工具执行 → Post Hook → output schema 校验。任何绕过 Registry 直接调工具的代码都违规。
- **不可变历史**:history 每步用 `[...history, x]` 重建,绝不原地 push;`redactSensitive` 在日志/快照前强制套用。
- **opaque 块**:模型返回但 TUI 不展示的 `thinking`/`signature` 以 `opaque_llm` 原样往返(只在 `opaque_block` 事件里收集,不进日志、不进快照明文),改这块要保证不泄漏。
- **凭据红线**:MCP Header/env、STDIO env、Hook stdin 只接受 `${UPPER_SNAKE_CASE}` 模板;展开值只存在于 transport 内存,**不进入** generation diagnostics、日志、TUI props、错误、snapshot。MCP 工具名形如 `mcp__<serverId>__<tool>`。

## 12. 已知问题与陷阱

- **TUI 重复输出 / 用户与 Agent 消息交错**:`BUG.md` 记录的当前未修问题。碰 `src/tui/hooks/`、`src/tui/conversation-state.ts`、`runner.ts` 前先读 `BUG.md`,避免重复劳动。
- **`test/` 目录是运行时产物**:`tests/e2e/demo.test.ts` 会真实在仓库根 `test/` 下创建/读回临时文件(`hello.txt` 等)。它不是受控源码,**不要手改、不要提交**,改 e2e 行为去改测试代码。
- **`.gitignore` 含其他项目遗留**:`cv.md`、`writing-samples/`、`jds/`、`portals.yml`、`.playwright-mcp/` 等条目与本仓库无关(从模板复制)。若新增 ContextWeftCode 专属忽略项,直接追加,不必清理这些遗留。
- **`CLAUDE.md` 是 `CLAUDE.md` 的同步副本**:两文件内容当前几乎一致;改规则时**两处都要改**,或确认其中一个已废弃,否则指令会分叉。
- **`.worktrees/`、`.omc/`、`.spec-workflow/` 已被 git 忽略**:本地产物/工具状态,不要提交,改它们无需进版本控制。
