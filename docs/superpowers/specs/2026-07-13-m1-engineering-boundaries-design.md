# M1 Agent CLI 工程边界设计

## 目标

在不引入 Prompt Cache、上下文压缩、会话持久化或完整权限系统的前提下，补齐 Agent CLI 最小闭环必须具备的状态、失败和平台边界。扩展能力通过当前真实消费者需要的稳定接口预留，不创建空壳模块。

## 方案选择

采用“MVP 必要工程闭环 + 稳定扩展边界”。不采用只覆盖 happy path 的极简方案，因为流式失败和工具重复执行会直接破坏最小闭环；不采用生产级全量方案，因为缓存、压缩、持久化和插件系统不属于 M1。

## Prompt 与运行时上下文

- `buildSystemPrompt()` 只生成稳定的行为、安全和工具使用原则。
- `buildRuntimeContext()` 把 cwd、平台等动态信息生成运行时上下文消息。
- 工具定义只通过 Function Calling 的 tools 参数提交，不在 system prompt 中重复工具列表。
- M1 不实现 Prompt Cache。usage 中的缓存统计为可选厂商元数据。
- Prompt 组装入口以后可接入 Skill、Memory、Hook，但 M1 不实现 provider 或 plugin 抽象。

## Turn 与会话状态

- `runAgentTurn()` 处理一条用户消息，持续执行 LLM 与工具循环，直到模型不再请求工具、用户取消或发生终止错误。
- TUI 会话状态拥有多轮 `messages`，Agent Loop 不拥有跨 Turn 会话生命周期。
- 同一会话最多一个活跃 Turn。
- 活跃 Turn 期间允许编辑输入并缓存一条待发送消息。已有待发送消息时再次提交只显示忙碌提示，不覆盖原消息。
- 当前 Turn 结束后自动提交待发送消息；取消当前 Turn 也视为结束，随后处理待发送消息。

## 流式协议

`LlmClient` 对 Core 暴露 SDK 无关事件：文本增量、工具输入增量、内容块结束、usage、完成和错误。适配器负责把 Anthropic 事件转换为内部事件，并在工具内容块结束时完成 JSON 输入解析。

Assistant 的文本块和 tool-use 块必须按模型原始顺序写入消息。并发工具结果按原 tool-use 顺序组装成下一条 tool-result 消息。

## 重试、取消与幂等性

- 只允许在收到首个流事件之前自动重试 429/5xx。
- 收到任一流事件后发生错误，不自动重放该 Turn。
- ReadFile、Glob、Grep 可视为只读工具；WriteFile、EditFile、Bash 视为非幂等工具，不自动重试。
- Ctrl+C 通过同一个 AbortSignal 传播到 LLM stream、ToolRegistry 和 Bash 子进程。
- 取消后清理流、timer 和子进程，并把 Turn 标记为已取消，不能残留 busy 状态。

## 文件与进程边界

- 所有文件工具复用统一路径解析，以会话 cwd 解析相对路径，并明确 UTF-8、BOM、CRLF/LF、二进制文件和大文件错误。
- M1 不实现 P2 路径沙箱，但路径解析结果必须规范化，为后续 P2 检查提供单一入口。
- WriteFile 使用同目录临时文件加 rename 的原子写策略；EditFile 在写入前检查源内容仍与读取时一致。
- Bash 限制 stdout/stderr 累积量，保留 exit code、signal、timeout 和 cancellation 的区别。
- Bash 子进程环境从 `process.env` 复制后,移除 `ANTHROPIC_API_KEY` 以及名称匹配 `/(API_KEY|TOKEN|SECRET|PASSWORD)$/i` 的变量。
- 超时或取消时终止 shell 及其直接子进程；更完整的跨平台进程树隔离不属于 M1。

## 上下文保护

M1 不实现 token 预估、压缩或摘要。记录 API usage；当模型返回上下文超限时，转换为明确、可恢复的领域错误，提示用户缩短输入或开始新会话。

## 工程配置

- 增加 `react` 运行时依赖和 `@types/react` 开发依赖。
- TypeScript 配置明确 JSX 模式和 Ink 所需模块解析。
- 多行输入使用已经批准的 Ctrl+O；实现前通过 Ink 按键测试验证。
- 高频文本增量在一个渲染周期内批量刷新，避免每个 token 独立触发完整组件树更新。

## 扩展边界

- `LlmClient`：未来增加模型适配器。
- `buildSystemPrompt()` / `buildRuntimeContext()`：未来组合 Skill、Memory、Hook 的实际数据。
- `PermissionChecker`：未来组合 P2、P4、P5。
- `AgentStepSnapshot`：未来交给 SessionStore 持久化。
- usage 可选元数据：未来承载 Prompt Cache 读写统计。

M1 不创建 `PromptCache`、`ContextManager`、`SessionStore` 或通用 Prompt provider 注册表。

## 验收

- 动态 cwd 不出现在 system prompt，工具 schema 不在 prompt 中重复。
- 多轮消息与 tool-use/tool-result 顺序正确。
- 同时只有一个活跃 Turn，最多缓存一条待发送消息。
- 首个流事件后的失败不重放 Turn 或工具。
- Ctrl+C 后没有活跃 stream、timer、工具或 busy 状态。
- API Key 不进入 Bash 子进程环境。
- 文件换行、原子写和跨平台 Bash 基础用例通过。
- React/TSX 工程配置可以 typecheck。

## 非范围

- Prompt Cache、token 预估、上下文压缩和摘要。
- 会话落盘、崩溃恢复和跨会话记忆。
- P2 路径沙箱、P4 用户确认和 P5 Worktree。
- Skill、Memory、Hook、MCP 和多模型后端实现。
- 完整进程容器、操作系统级沙箱和进程树隔离。
