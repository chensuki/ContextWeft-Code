# ContextWeftCode Agent — 项目指令(CLAUDE.md)

> 本文件是 Claude Code / Cursor / Codex 等 AI 编码工具的**项目级系统指令**。
> 启动时自动加载,优先级高于默认行为。

## 1. 项目一句话

CLI Coding Agent,模仿 Claude Code,TypeScript 实现,带 6 大编程工具 + Agent Loop + 5 层权限。

## 2. 当前阶段

**M2 Extension Runtime** — 在 M1 闭环上增加 Slash Command、`SKILL.md`、MCP Client
(STDIO + Streamable HTTP)和安全 Hook;当前处于实施计划已确认、尚未写生产代码的状态。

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

## 4. 目录结构(M1 范围)

```
ContextWeftCode/
├── CLAUDE.md                         ← 本文件
├── package.json
├── tsconfig.json
├── biome.json
├── .env.example
├── .gitignore
├── README.md
├── docs/
│   ├── ContextWeftCode-need.md        ← 完整 SRS(FR-001 ~ FR-015)
│   └── M1/
│       ├── SPEC.md                   ← M1 详细规格
│       ├── TASKS.md                  ← M1 任务拆分
│       └── CHECKLIST.md              ← M1 验收清单
├── src/
│   ├── index.ts                      ← CLI 入口
│   ├── core/
│   │   ├── agent-loop/               ← FR-003 Agent Loop
│   │   ├── prompt/                   ← 稳定 Prompt + 动态运行上下文
│   │   └── tool-registry/            ← 工具注册表
│   ├── tools/                        ← FR-002 6 大工具
│   │   ├── read-file.ts
│   │   ├── write-file.ts
│   │   ├── edit-file.ts
│   │   ├── bash.ts
│   │   ├── glob.ts
│   │   └── grep.ts
│   ├── llm/                          ← SDK 无关接口 + AnthropicProtocolAdapter + Provider profiles
│   ├── tui/                          ← FR-001 TUI
│   ├── permissions/                  ← FR-008 P1 + P3
│   └── lib/logger.ts                 ← 统一日志与敏感信息脱敏
└── tests/
    ├── core/
    ├── tools/
    └── e2e/
```

## 5. 编码规范(强制)

- 函数 ≤ 50 行,文件 ≤ 800 行
- 命名:`camelCase` 变量函数,`PascalCase` 类型/类,`UPPER_SNAKE_CASE` 常量
- **不可变性**:禁止修改入参对象,必须返回新对象
- **错误处理**:始终 try/catch,业务错误用自定义 Error 子类
- **日志**:`src/lib/logger.ts` 统一封装,禁止裸 `console.log`
- **注释**:公共函数必须 JSDoc,关键逻辑解释 why(不解释 what)
- **测试**:核心模块必须单测,目标覆盖率 ≥ 80%(见 NFR-M-2)

### M1 已建立的工程边界(M2 继续遵守)

- system prompt 只放稳定规则;cwd / platform 等动态事实必须放 runtime context message
- 工具 schema 只通过 Function Calling tools 参数提交,禁止复制进 prompt
- 单会话最多一个活跃 Agent Turn + 一条 pending message
- LLM 只允许在首个流事件前自动重试;流开始后禁止重放 Turn 或已执行工具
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
pnpm dev                      # 启动 TUI(开发态)
pnpm dev:env                  # 启动 TUI 并从 .env 注入(node --env-file)
pnpm test                     # vitest run(离线,skip 真实 API)
pnpm test:coverage            # 覆盖率报告
pnpm test:integration         # 用 .env 注入密钥跑真实 API 集成(产生费用)
pnpm lint                     # biome lint
pnpm format                   # biome format
pnpm typecheck                # tsc --noEmit
```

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
