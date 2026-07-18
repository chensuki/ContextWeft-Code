# M1 MVP — 任务拆分

> 工期估算:16 个工作日
> 依赖关系:Phase N 必须等 Phase N-1 通过
> 任务状态:`[ ]` 待开始 / `[~]` 进行中 / `[x]` 完成 / `[!]` 阻塞

---

## Phase 1 — 脚手架(1 天)

- [x] **T1.1** `pnpm init` + 创建 `package.json`,设置 `"type": "module"`、`"private": true`
- [x] **T1.2** 写 `tsconfig.json`(strict, ESNext, NodeNext,`jsx: react-jsx`)
- [x] **T1.3** 写 `biome.json`(启用 lint + format rules)
- [x] **T1.4** 创建目录骨架(`src/core/agent-loop/`、`src/core/prompt/`、`src/core/tool-registry/`、`src/tools/`、`src/llm/`、`src/tui/`、`src/permissions/`、`src/lib/`、`tests/`)
- [x] **T1.5** 写 `.gitignore`(忽略 `node_modules/`、`dist/`、`.env`、`*.log`、`coverage/`)
- [x] **T1.6** 写 `.env.example`:列出必填 `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` 和可选 `LLM_BASE_URL` / `LOG_LEVEL`,不包含真实凭据或默认模型
- [x] **T1.7** `pnpm add -D typescript @types/node @types/react tsx vitest @vitest/coverage-v8 @biomejs/biome`
- [x] **T1.8** `pnpm add @anthropic-ai/sdk react ink ink-spinner ink-text-input zod fast-glob zod-to-json-schema`
- [x] **T1.9** 在 `package.json` 配 scripts(`dev` / `dev:env` / `test` / `lint` / `format` / `typecheck` / `test:coverage`);`dev` 读取调用进程环境,`dev:env` 显式使用 Node `--env-file=.env`,不引入 dotenv
- [x] **T1.10** 实现 `src/lib/logger.ts`:统一日志级别和敏感字段脱敏,禁止输出 API Key / Authorization / URL 凭据
- [x] **T1.11** 实现 `src/core/types.ts`:统一拥有 `Role`、`JsonValue`、`OpaqueLlmBlock`、`ContentBlock`、`Message`、`ToolResult`;Message 支持 visible/internal,错误结果含 `is_recoverable`,`src/llm/types.ts` 不重复定义 `JsonValue` / `OpaqueLlmBlock`
- [x] **T1.12** 写 `README.md`(项目介绍 + 安装 + 运行;说明 shell 环境变量与可选 `.env` 注入方式)

**Phase 1 Done 标志**:`pnpm install` 成功,`pnpm typecheck` 通过,`pnpm test` 空跑通过。

---

## Phase 2 — LLM 协议适配与 Provider Profile(3 天)

- [x] **T2.1** `src/llm/types.ts`:定义 SDK 无关的 `LlmClient` / `LlmStreamRequest` / `LlmToolDefinition` / `LlmStreamEvent` / `LlmUiEvent` / `TokenUsage`;内部事件包含 `opaque_block`,UI-safe 类型排除该事件
- [x] **T2.2** `src/llm/providers.ts`:登记四个 `ProviderProfile`,包含默认 Base URL 与 `api-key` / `auth-token` 认证映射
- [x] **T2.3** `src/llm/config.ts`:实现并导出 `DEFAULT_MAX_OUTPUT_TOKENS = 4096`,构建 `LlmConfig` 时用作 `maxOutputTokens`;只读取通用 `LLM_*` 配置,模型必填且不提供默认值,非法配置在联网前失败;Base URL 除回环 HTTP 外必须使用 HTTPS
- [x] **T2.4** `src/llm/factory.ts`:按 Profile 显式映射 SDK 认证并把相反字段设为 `null`,传入项目 logger,构造 `maxRetries: 0` 的单次尝试 `AnthropicProtocolAdapter`;中和 SDK ambient 认证回退,最终以 `withPreStreamRetry(adapter, policy)` 返回 `LlmClient`
- [x] **T2.5** `src/llm/anthropic-protocol-adapter.ts`:转换 text/tool/stop/usage/error;按 index 聚合白名单 `thinking` / `redacted_thinking` 并在 block stop 发出完整 `opaque_block`,未知内容块返回 `ProtocolError`
- [x] **T2.6** `src/llm/format.ts`:实现内部 `Message` ↔ Anthropic Messages 格式互转,保持 text/tool/opaque 原始顺序;仅已验证的 assistant 响应可构造 opaque,拒绝普通输入或非 assistant opaque
- [x] **T2.7** `src/llm/schema.ts`:用 `zod-to-json-schema` 实现 Zod → JSON Schema 转换
- [x] **T2.8** `src/llm/errors.ts`:归一化 LLM 错误及可恢复性,仅保留脱敏 Provider / request ID
- [x] **T2.9** `src/llm/retry.ts`:实现 `withPreStreamRetry(adapter, policy)` 作为唯一重试所有者,在首事件前为 429、可重试 5xx 和连接失败创建全新单次尝试;遵守 Retry-After,否则指数退避 + jitter,最多 3 次;adapter 每次只发起一次 SDK 请求,Abort 与 Agent Loop 永不重试
- [x] **T2.10** `tests/fixtures/llm/{anthropic,glm,deepseek,minimax}`:提供脱敏 fixture 数据与 builder,覆盖纯文本、单/多工具调用、碎片参数、多轮结果、opaque wire block 与预期归一化事件、stop/usage/request ID、auth/rate/context/protocol/non-standard errors
  - ⚠️ 缺口:non-standard error(如 5xx 服务端错误)case 未单独建模;当前 4 类错误(auth/rate/context/protocol)已覆盖核心映射路径,5xx 由 `errors.ts` 的 `status >= 500` 兜底分支处理且有 retry 测试间接覆盖
- [x] **T2.11** `tests/llm/` 单元与契约测试:实现遍历四 Provider fixture 的统一断言 harness;覆盖 config/profile/auth 隔离(含 ambient `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`)、格式转换、adapter 级 opaque 协议往返、`LlmUiEvent` 排除、logger/error 脱敏、opaque 注入拒绝、非法 JSON/未知内容块、重试/禁止重放/Abort
- [x] **T2.12** `tests/llm/integration.test.ts`:仅在所选 Provider 的通用 `LLM_*` 配置完整时运行真实集成,验证短文本和无副作用工具调用,不得输出 Key 或隐藏推理

**Phase 2 Done 标志**:四个 Provider fixture 产生相同内部语义;碎片化 Tool Use 聚合完成后只解析一次;opaque 完成协议往返且被 `LlmUiEvent` 排除;SDK 环境回退与内建重试均已禁用。

---

## Phase 3 — 工具注册表 + 6 工具(3 天)

- [x] **T3.1** `src/core/tool-registry/types.ts`:定义带 input/output Zod schema 的 `ToolSpec`、`Tool`、`ToolContext`、`ToolRegistryConfig`
- [x] **T3.2** `src/core/tool-registry/index.ts`:`ToolRegistry` 类,提供 `register` / `getSchemas` / `execute`;接受必填的 `checkPermission` 注入点,最终执行顺序为 P1 → input 校验 → P3 → 统一超时 → 异常归一化 → output 校验;Phase 3 单测显式注入 checker stub,不在生产代码保留 allow-all 默认值
- [x] **T3.3** `src/tools/path-utils.ts`:以会话 cwd 解析并规范化路径,作为未来 P2 的唯一接入点
- [x] **T3.4** `src/tools/text-utils.ts`:UTF-8 fatal 解码、BOM 检测、NUL/binary 拒绝、CRLF/LF 检测和原子临时文件写入
- [x] **T3.5** `src/tools/_utils.ts`:`truncateResult(text, maxChars)` 以及 Bash 1 MiB 有界头尾缓冲
- [x] **T3.6** `src/tools/read-file.ts`:ReadFile 实现;offset/limit 为 1-based 文本行
- [x] **T3.7** `src/tools/write-file.ts`:WriteFile 实现(自动 mkdir -p + 同目录临时文件 + rename + 失败清理)
- [x] **T3.8** `src/tools/edit-file.ts`:EditFile 实现(old_string 唯一性校验 + 保留 BOM/EOL + 写前二次读取冲突检测)
- [x] **T3.9** `src/tools/bash.ts`:跨平台 shell、结构化 exit 元数据、AbortSignal、1 MiB 有界输出;子进程环境移除名称匹配 `/(API_KEY|TOKEN|SECRET|PASSWORD)$/i` 的变量
- [x] **T3.10** `src/tools/glob.ts`:Glob 实现(fast-glob)
- [x] **T3.11** `src/tools/grep.ts`:Grep 实现(优先 rg,fallback Node)
- [x] **T3.12** `src/tools/index.ts`:统一导出 + 预设注册函数 `registerBuiltinTools(registry)`
- [x] **T3.13** 单测:每个工具一份 `tests/tools/<name>.test.ts`(真实文件系统,用 tmp 目录隔离);覆盖 schema、结构化错误、可恢复性和默认超时
- [x] **T3.14** Grep 单测覆盖正则、`glob` 文件类型过滤、`context` 上下文行数、rg fallback 和大结果截断
- [x] **T3.15** 文件语义测试:相对/绝对路径、UTF-8 BOM、CRLF/LF、binary 拒绝、原子写失败清理和 EditFile 并发冲突
- [x] **T3.16** Bash 测试:exit code、signal、timeout、cancel、1 MiB 输出截断、敏感环境变量不可见和直接子进程终止

**Phase 3 Done 标志**:6 个工具都能单独跑通,ToolRegistry 注册后能列表 + 执行。

---

## Phase 4 — Agent Turn / ReAct Loop(3 天)

- [x] **T4.1** `src/core/agent-loop/types.ts`:定义 `AgentTurnConfig` / `AgentTurnResult` / `AgentStepSnapshot` / `SnapshotMessage` / `SnapshotContentBlock` / `SnapshotOpaqueLlmBlock`,`AgentTurnConfig.onEvent` 只接收 `LlmUiEvent`
- [x] **T4.2** `src/core/agent-loop/loop.ts`:实现 `runAgentTurn(config): Promise<AgentTurnResult>`,不修改传入 messages;按原始顺序消费并保存 `opaque_block`,只向 UI 转发 `LlmUiEvent`,Agent Loop 永不重试 LLM
  - while (steps < maxSteps) 循环
  - 调用 `llmClient.stream`
  - 把 ToolRegistry 的 ToolSpec 转换为 `LlmToolDefinition`
  - 按顺序组装 text/tool-use content block
  - 检查 message stop 和 tool-use 终止条件
- [x] **T4.3** 在 tool content block stop 后解析完整 JSON;解析失败返回 `ProtocolError`,不得执行工具
- [x] **T4.4** 实现工具并发执行(`Promise.all`),tool-result 按原 tool-use 顺序回填
- [x] **T4.5** 实现死循环检测:对 `{ name, input }` 递归排序 key 后序列化,维护最近 N 个调用签名;结果文本不参与判定
- [x] **T4.6** 实现异常隔离:工具抛错 → 结构化 ToolResult;WriteFile/EditFile/Bash 按非幂等操作处理,执行后不得因 LLM 断流而重放
- [x] **T4.7** 实现 `AgentStepSnapshot`:逐层复制为新对象,按原类型与顺序把 opaque 值替换为脱敏占位符,不得修改 live history;快照只用于观察且不得作为 LLM 输入,M1 不落会话文件
- [x] **T4.8** `src/core/prompt/system-prompt.ts`:实现稳定规则 `buildSystemPrompt()`,不得包含 cwd 或完整 tool schema
- [x] **T4.9** `src/core/prompt/runtime-context.ts`:实现 `buildRuntimeContext({ cwd, platform })`,返回 `visibility: 'internal'` 的 Turn-local user message
- [x] **T4.10** 单测 `tests/core/agent-loop/`:mock LLM + mock 工具,验证各种路径
  - 单步答完(无工具调用)
  - 多步调用 2 个工具
  - 工具异常被 LLM 看到
  - 死循环被检测
  - 同一响应内多个工具并发执行,结果按原 tool_use 顺序回填
  - snapshot 可 JSON round-trip,不含 API Key
  - opaque 不进入 `LlmUiEvent`/日志,在 snapshot 中仅保留脱敏类型/顺序占位符
  - 拒绝普通输入或非 assistant 消息注入 opaque
  - snapshot 不得用作请求历史发送给 LLM
  - 输入 messages 不被修改,新数组包含本 Turn 完整消息
  - 流开始后失败不重放 LLM 请求或已执行工具
  - system prompt 不含动态 cwd 或 tool schema,runtime context 含 cwd/platform
  - internal runtime context 会发送给 LLM,但从可见事件/历史投影中排除

**Phase 4 Done 标志**:用 mock LLM 跑通各种终止路径。

---

## Phase 5 — 权限 P1 + P3(1 天)

- [x] **T5.1** `src/permissions/p1-whitelist.ts`:工具白名单校验(未知工具名 → 拒绝)
- [x] **T5.2** `src/permissions/p3-bash-audit.ts`:危险命令模式匹配(8 条正则)
- [x] **T5.3** `src/permissions/index.ts`:`checkPermission(toolCall, ctx): { allowed: boolean; reason?: string }`
- [x] **T5.4** 组合 P1 与 P3 为 `checkPermission`,注入 ToolRegistry;Agent Turn 只能调用 `ToolRegistry.execute()`,不重复实现权限逻辑
- [x] **T5.5** 所有调用(包括测试和未来非 AgentLoop 消费者)统一经过 ToolRegistry,禁止绕过权限闸门直接执行工具
- [x] **T5.6** 单测 `tests/permissions/p1.test.ts` + `tests/permissions/p3.test.ts`:覆盖 8 条危险模式和不应误拦截的安全命令
  - ⚠️ 实现差异:合并为单一 `tests/permissions/permissions.test.ts`(未拆分 p1/p3 两文件);8 条危险模式 + 安全反例全部覆盖

**Phase 5 Done 标志**:每个危险命令模式都有对应测试用例,100% 命中。

---

## Phase 6 — TUI(3 天)

- [x] **T6.1** `src/tui/app.tsx`:Ink App 组件,布局 = 历史区 + 输入区
- [x] **T6.2** `src/tui/components/Message.tsx`:渲染单条消息(text + tool_use + tool_result);历史投影跳过 `visibility: 'internal'` 消息和 `opaque_llm` block,意外传入的 snapshot 脱敏占位符也不得渲染
- [x] **T6.3** `src/tui/components/InputBox.tsx`:输入组件,Enter 提交、Ctrl+O 插入换行;先用 Ink 按键事件测试确认 Ctrl+O 可独立识别;M1 不实现 ↑/↓ 历史回溯
- [x] **T6.4** `src/tui/components/ToolCall.tsx`:工具调用可视化(`🔧 ReadFile(...)` 样式)
- [x] **T6.5** `src/tui/colors.ts`:颜色常量(用户 = 蓝、助手 = 默认、工具 = 灰、成功 = 绿、失败 = 红)
- [x] **T6.6** `src/tui/hooks/useAgentTurn.ts`:把 `LlmUiEvent` 桥接到 React state,同一渲染周期批量合并 text delta
- [x] **T6.7** `src/tui/hooks/useConversation.ts`:持有 messages、`idle | running`、一个 pending message 和当前 AbortController
- [x] **T6.8** 实现提交状态机:idle 时启动 Turn;running 且 pending 为空时保存一条;pending 已占用时提示忙碌且不覆盖;Turn 结束后自动消费 pending
- [x] **T6.9** TUI 单测:Ctrl+O、单活跃 Turn、pending 容量 1、自动消费、重复提交提示、Ctrl+C 清理和 batched render;组件/历史测试证明 internal 消息、opaque 值及 snapshot 脱敏占位符均不渲染
  - ⚠️ 缺口:Ctrl+C 信号清理的 TUI 层用例缺失(bash.test.ts 已覆盖进程级 abort);重复提交提示仅通过 notice 文案间接覆盖,无独立用例。batched render、单活跃 Turn、pending、自动消费、组件脱敏均已覆盖
- [x] **T6.10** `src/tui/index.tsx`:导出 `renderApp()`
- [x] **T6.11** 修复多行输入与长历史重绘:用项目内受控编辑器替代 `ink-text-input` 的私有光标模型;单一 `useInput` 处理 Ctrl+O/Enter/方向键/删除,`usePaste` 原子插入完整文本,Unicode grapheme 安全;已完成历史使用 Ink `Static` 固化,动态流与输入区继续增量渲染。真实按键、bracketed paste、行间移动和非 debug Ink 静态历史回归测试通过;未实现已提交命令历史。

**Phase 6 Done 标志**:能启动 TUI,流式看到 token,能看到工具调用。

---

## Phase 7 — 集成 + 验收(2 天)

- [x] **T7.1** `src/index.ts`:CLI 入口,流程 = 校验 LLM Provider/model/key/base URL → 初始化 LlmClient → 注册 6 工具 → 构建稳定 system prompt → 启动 TUI;用户提交后运行 Agent Turn
- [x] **T7.2** 端到端测试 `tests/e2e/demo.test.ts`:用脚本注入用户输入,验证完整闭环(可 mock LLM 加快)
- [x] **T7.3** 跑 `pnpm test:coverage`,确认 ≥ 80%
- [x] **T7.4** 跑 `pnpm lint`,确认 0 警告
- [x] **T7.5** 跑 `pnpm typecheck`,确认 0 报错
- [x] **T7.6** 手动跑 §1 Demo 场景,确认 5 步全部成功
- [ ] **T7.7** 写 `README.md` 的"使用截图"段(用 `asciinema` 录制)
  - 替代:已用静态 SVG `docs/assets/m1-demo.svg` 作为 Demo 截图;asciinema 动态录制待补
- [x] **T7.8** 逐条对照 `CHECKLIST.md` 打勾
- [x] **T7.9** 实现 `tests/performance/measure.ts`:预热 5 次、采集 30 次、nearest-rank P95;本地 mock 指标与真实 API 首 token 指标分开输出
- [x] **T7.10** 在 Windows、Linux、macOS CI 或等价环境运行跨平台用例;命令 fixture 使用 `node -e`,不使用 `ls` / `sleep` / `false`
- [x] **T7.11** e2e 工程边界:两轮消息顺序、一个 pending message、首事件后断流不重放工具、Ctrl+C 无残留 busy、Bash 看不到 LLM 或厂商专属凭据、上下文超限可恢复、四 Provider fixture 契约一致

**Phase 7 Done 标志**:所有勾选框打勾,DoD 全部满足。

---

## 总览

| Phase | 范围 | 工作日 | 累计 |
|-------|------|--------|------|
| 1 | 脚手架 | 1 | 1 |
| 2 | LLM 协议适配与 Provider Profile | 3 | 4 |
| 3 | 6 工具 + 注册表 | 3 | 7 |
| 4 | Agent Loop | 3 | 10 |
| 5 | 权限 P1+P3 | 1 | 11 |
| 6 | TUI | 3 | 14 |
| 7 | 集成 + 验收 | 2 | 16 |

## 风险与备选

| 风险 | 备选方案 |
|------|---------|
| Anthropic Messages 兼容行为漂移 | 四 Provider 共用离线契约测试;真实集成测试失败时先更新 fixture 并定位最小差异,不得直接复制厂商 adapter |
| Ink / shell 在不同平台行为不一致 | Windows、Linux、macOS 使用同一组 Node 命令 fixture;平台差异测试不得跳过 |
| `EditFile` 大文件性能 | M1 限制文件 < 1MB |
| Ripgrep 依赖 | Grep 工具 fallback 到纯 Node `fs.readFile` 遍历 |

## 关键里程碑

- **Day 4** = 四 Provider 通过统一 LLM 协议契约
- **Day 7** = 6 工具能单独跑通
- **Day 10** = Agent Turn / ReAct Loop 单测全过
- **Day 14** = TUI 能流式渲染
- **Day 16** = Demo 场景全部跑通,M1 完成
