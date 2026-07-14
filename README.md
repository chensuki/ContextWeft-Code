# ContextWeftCode

ContextWeftCode 是一个使用 TypeScript 编写的终端编程 Agent。M1 支持通过 Anthropic
Messages 协议接入 Anthropic、GLM、DeepSeek 或 MiniMax，并允许模型调用 6 个本地编程工具。

## 安装

要求 Node.js 20+ 和 pnpm。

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
```

`performance:local` 会先预热 5 次，再采集 30 次并计算 nearest-rank P95。真实 API 首 token
测试不会默认运行；确认可产生 API 调用费用后，可执行
`pnpm performance:local -- --real-api`。报告中的 `runtimeAssembly` 只衡量运行时装配，不冒充交互式
TUI 冷启动；后者必须在真实 TTY 中单独验收。

## M1 架构

```text
用户输入 -> Ink TUI -> Agent Loop -> LlmClient -> AnthropicProtocolAdapter -> 当前 Provider
                         |
                         +-> ToolRegistry -> P1/P3 权限 -> 6 个内置工具 -> 本地工作区
```

Agent Loop 只认识统一的 `LlmClient`，不知道当前厂商。Provider Profile 负责端点和认证差异，
ToolRegistry 则统一完成 schema 校验、权限检查、超时和结构化错误处理。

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
