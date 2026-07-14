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

也可以复制 `.env.example` 为被 Git 忽略的 `.env`，然后使用 `pnpm dev:env`。应用不会创建、
修改或输出 `.env`。

## 开发命令

```bash
pnpm test
pnpm test:coverage
pnpm lint
pnpm typecheck
```

## M1 架构

```text
TUI -> Agent Loop -> LlmClient -> AnthropicProtocolAdapter -> selected provider
                  -> ToolRegistry -> permissions -> six built-in tools
```

## 使用

运行 `pnpm dev` 后，在终端输入自然语言任务。Enter 提交，Ctrl+O 插入换行，任务运行中按
Ctrl+C 可取消。

## Demo

M1 完成后将在此补充终端录制。
