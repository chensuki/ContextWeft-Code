# M1 MVP — 任务拆分

> 工期估算:15 个工作日(3 周)
> 依赖关系:Phase N 必须等 Phase N-1 通过
> 任务状态:`[ ]` 待开始 / `[~]` 进行中 / `[x]` 完成 / `[!]` 阻塞

---

## Phase 1 — 脚手架(1 天)

- [ ] **T1.1** `pnpm init` + 创建 `package.json`,设置 `"type": "module"`、`"private": true`
- [ ] **T1.2** 写 `tsconfig.json`(strict, ESNext, NodeNext,`jsx: react-jsx`)
- [ ] **T1.3** 写 `biome.json`(启用 lint + format rules)
- [ ] **T1.4** 创建目录骨架(`src/core/agent-loop/`、`src/core/prompt/`、`src/core/tool-registry/`、`src/tools/`、`src/llm/`、`src/tui/`、`src/permissions/`、`src/lib/`、`tests/`)
- [ ] **T1.5** 写 `.gitignore`(忽略 `node_modules/`、`dist/`、`.env`、`*.log`、`coverage/`)
- [ ] **T1.6** 写 `.env.example`(列出 `ANTHROPIC_API_KEY` 等)
- [ ] **T1.7** `pnpm add -D typescript @types/node @types/react tsx vitest @vitest/coverage-v8 @biomejs/biome`
- [ ] **T1.8** `pnpm add @anthropic-ai/sdk react ink ink-spinner ink-text-input zod fast-glob zod-to-json-schema`
- [ ] **T1.9** 在 `package.json` 配 scripts(`dev` / `dev:env` / `test` / `lint` / `format` / `typecheck` / `test:coverage`);`dev` 读取调用进程环境,`dev:env` 显式使用 Node `--env-file=.env`,不引入 dotenv
- [ ] **T1.10** 实现 `src/lib/logger.ts`:统一日志级别和敏感字段脱敏,禁止输出 API Key / Authorization / URL 凭据
- [ ] **T1.11** 实现 `src/core/types.ts`:通用类型(`Role`、`ContentBlock`、`Message`、`ToolResult`);Message 支持 visible/internal,错误结果含 `is_recoverable`
- [ ] **T1.12** 写 `README.md`(项目介绍 + 安装 + 运行;说明 shell 环境变量与可选 `.env` 注入方式)

**Phase 1 Done 标志**:`pnpm install` 成功,`pnpm typecheck` 通过,`pnpm test` 空跑通过。

---

## Phase 2 — LLM 客户端(2 天)

- [ ] **T2.1** 实现 `src/llm/types.ts`:SDK 无关的 `LlmClient` / `LlmStreamRequest` / `LlmToolDefinition` / `LlmStreamEvent` / `TokenUsage`,cache 统计字段可选
- [ ] **T2.2** 实现 `src/llm/client.ts`:封装 Anthropic SDK,把文本、tool input、block stop、usage、message stop 和错误转换为内部 async event stream
- [ ] **T2.3** 实现 `src/llm/format.ts`:内部 `Message` ↔ Anthropic API 格式互转,保持 content block 原始顺序
- [ ] **T2.4** 实现 `src/llm/schema.ts`:Zod input/output schema → JSON Schema 转换(用已登记的 `zod-to-json-schema`)
- [ ] **T2.5** 实现 `src/llm/errors.ts`:`LLMError` / `RateLimitError` / `AuthError` / `ProtocolError` / `ContextLimitError`,标明可恢复性
- [ ] **T2.6** 实现 `src/llm/retry.ts`:仅首个流事件前对 429/5xx 重试;优先 Retry-After,否则指数退避 + jitter,最多 3 次;AbortSignal 立即取消 timer
- [ ] **T2.7** 实现 `src/llm/config.ts`:读取并校验 `ANTHROPIC_API_KEY` / `CLAUDE_MODEL`;缺失或空值在启动时返回脱敏错误;`DEFAULT_MAX_OUTPUT_TOKENS = 4096`
- [ ] **T2.8** 单测 `tests/llm/`:覆盖格式、schema、碎片化 tool JSON、非法 JSON、stop reason、usage、首事件前重试、首事件后不重试和 Abort 清理
- [ ] **T2.9** 写 `tests/llm/integration.test.ts`(真实 API,仅当进程环境存在 `ANTHROPIC_API_KEY` 时运行,测试输出不得回显 Key)

**Phase 2 Done 标志**:`LlmClient.stream()` 能输出完整内部事件序列,碎片化 tool input 正确解析,首事件后的失败不重放。

---

## Phase 3 — 工具注册表 + 6 工具(3 天)

- [ ] **T3.1** `src/core/tool-registry/types.ts`:定义带 input/output Zod schema 的 `ToolSpec`、`Tool`、`ToolContext`、`ToolRegistryConfig`
- [ ] **T3.2** `src/core/tool-registry/index.ts`:`ToolRegistry` 类,提供 `register` / `getSchemas` / `execute`;接受必填的 `checkPermission` 注入点,最终执行顺序为 P1 → input 校验 → P3 → 统一超时 → 异常归一化 → output 校验;Phase 3 单测显式注入 checker stub,不在生产代码保留 allow-all 默认值
- [ ] **T3.3** `src/tools/path-utils.ts`:以会话 cwd 解析并规范化路径,作为未来 P2 的唯一接入点
- [ ] **T3.4** `src/tools/text-utils.ts`:UTF-8 fatal 解码、BOM 检测、NUL/binary 拒绝、CRLF/LF 检测和原子临时文件写入
- [ ] **T3.5** `src/tools/_utils.ts`:`truncateResult(text, maxChars)` 以及 Bash 1 MiB 有界头尾缓冲
- [ ] **T3.6** `src/tools/read-file.ts`:ReadFile 实现;offset/limit 为 1-based 文本行
- [ ] **T3.7** `src/tools/write-file.ts`:WriteFile 实现(自动 mkdir -p + 同目录临时文件 + rename + 失败清理)
- [ ] **T3.8** `src/tools/edit-file.ts`:EditFile 实现(old_string 唯一性校验 + 保留 BOM/EOL + 写前二次读取冲突检测)
- [ ] **T3.9** `src/tools/bash.ts`:跨平台 shell、结构化 exit 元数据、AbortSignal、1 MiB 有界输出;子进程环境移除名称匹配 `/(API_KEY|TOKEN|SECRET|PASSWORD)$/i` 的变量
- [ ] **T3.10** `src/tools/glob.ts`:Glob 实现(fast-glob)
- [ ] **T3.11** `src/tools/grep.ts`:Grep 实现(优先 rg,fallback Node)
- [ ] **T3.12** `src/tools/index.ts`:统一导出 + 预设注册函数 `registerBuiltinTools(registry)`
- [ ] **T3.13** 单测:每个工具一份 `tests/tools/<name>.test.ts`(真实文件系统,用 tmp 目录隔离);覆盖 schema、结构化错误、可恢复性和默认超时
- [ ] **T3.14** Grep 单测覆盖正则、`glob` 文件类型过滤、`context` 上下文行数、rg fallback 和大结果截断
- [ ] **T3.15** 文件语义测试:相对/绝对路径、UTF-8 BOM、CRLF/LF、binary 拒绝、原子写失败清理和 EditFile 并发冲突
- [ ] **T3.16** Bash 测试:exit code、signal、timeout、cancel、1 MiB 输出截断、敏感环境变量不可见和直接子进程终止

**Phase 3 Done 标志**:6 个工具都能单独跑通,ToolRegistry 注册后能列表 + 执行。

---

## Phase 4 — Agent Turn / ReAct Loop(3 天)

- [ ] **T4.1** `src/core/agent-loop/types.ts`:`AgentTurnConfig` / `AgentTurnResult` / `AgentStepSnapshot`
- [ ] **T4.2** `src/core/agent-loop/loop.ts`:实现 `runAgentTurn(config): Promise<AgentTurnResult>`,不修改传入 messages
  - while (steps < maxSteps) 循环
  - 调用 `llmClient.stream`
  - 把 ToolRegistry 的 ToolSpec 转换为 `LlmToolDefinition`
  - 按顺序组装 text/tool-use content block
  - 检查 message stop 和 tool-use 终止条件
- [ ] **T4.3** 在 tool content block stop 后解析完整 JSON;解析失败返回 `ProtocolError`,不得执行工具
- [ ] **T4.4** 实现工具并发执行(`Promise.all`),tool-result 按原 tool-use 顺序回填
- [ ] **T4.5** 实现死循环检测:对 `{ name, input }` 递归排序 key 后序列化,维护最近 N 个调用签名;结果文本不参与判定
- [ ] **T4.6** 实现异常隔离:工具抛错 → 结构化 ToolResult;WriteFile/EditFile/Bash 按非幂等操作处理,执行后不得因 LLM 断流而重放
- [ ] **T4.7** 实现 `AgentStepSnapshot`:每步输出可 JSON 序列化的 step、消息列表和近期调用签名;M1 不落会话文件
- [ ] **T4.8** `src/core/prompt/system-prompt.ts`:实现稳定规则 `buildSystemPrompt()`,不得包含 cwd 或完整 tool schema
- [ ] **T4.9** `src/core/prompt/runtime-context.ts`:实现 `buildRuntimeContext({ cwd, platform })`,返回 `visibility: 'internal'` 的 Turn-local user message
- [ ] **T4.10** 单测 `tests/core/agent-loop/`:mock LLM + mock 工具,验证各种路径
  - 单步答完(无工具调用)
  - 多步调用 2 个工具
  - 工具异常被 LLM 看到
  - 死循环被检测
  - 同一响应内多个工具并发执行,结果按原 tool_use 顺序回填
  - snapshot 可 JSON round-trip,不含 API Key
  - 输入 messages 不被修改,新数组包含本 Turn 完整消息
  - 流开始后失败不重放 LLM 请求或已执行工具
  - system prompt 不含动态 cwd 或 tool schema,runtime context 含 cwd/platform
  - internal runtime context 会发送给 LLM,但 TUI 历史不渲染

**Phase 4 Done 标志**:用 mock LLM 跑通各种终止路径。

---

## Phase 5 — 权限 P1 + P3(1 天)

- [ ] **T5.1** `src/permissions/p1-whitelist.ts`:工具白名单校验(未知工具名 → 拒绝)
- [ ] **T5.2** `src/permissions/p3-bash-audit.ts`:危险命令模式匹配(8 条正则)
- [ ] **T5.3** `src/permissions/index.ts`:`checkPermission(toolCall, ctx): { allowed: boolean; reason?: string }`
- [ ] **T5.4** 组合 P1 与 P3 为 `checkPermission`,注入 ToolRegistry;Agent Turn 只能调用 `ToolRegistry.execute()`,不重复实现权限逻辑
- [ ] **T5.5** 所有调用(包括测试和未来非 AgentLoop 消费者)统一经过 ToolRegistry,禁止绕过权限闸门直接执行工具
- [ ] **T5.6** 单测 `tests/permissions/p1.test.ts` + `tests/permissions/p3.test.ts`:覆盖 8 条危险模式和不应误拦截的安全命令

**Phase 5 Done 标志**:每个危险命令模式都有对应测试用例,100% 命中。

---

## Phase 6 — TUI(3 天)

- [ ] **T6.1** `src/tui/app.tsx`:Ink App 组件,布局 = 历史区 + 输入区
- [ ] **T6.2** `src/tui/components/Message.tsx`:渲染单条消息(text + tool_use + tool_result)
- [ ] **T6.3** `src/tui/components/InputBox.tsx`:输入组件,Enter 提交、Ctrl+O 插入换行;先用 Ink 按键事件测试确认 Ctrl+O 可独立识别;M1 不实现 ↑/↓ 历史回溯
- [ ] **T6.4** `src/tui/components/ToolCall.tsx`:工具调用可视化(`🔧 ReadFile(...)` 样式)
- [ ] **T6.5** `src/tui/colors.ts`:颜色常量(用户 = 蓝、助手 = 默认、工具 = 灰、成功 = 绿、失败 = 红)
- [ ] **T6.6** `src/tui/hooks/useAgentTurn.ts`:把 LlmStreamEvent 桥接到 React state,同一渲染周期批量合并 text delta
- [ ] **T6.7** `src/tui/hooks/useConversation.ts`:持有 messages、`idle | running`、一个 pending message 和当前 AbortController
- [ ] **T6.8** 实现提交状态机:idle 时启动 Turn;running 且 pending 为空时保存一条;pending 已占用时提示忙碌且不覆盖;Turn 结束后自动消费 pending
- [ ] **T6.9** TUI 单测:Ctrl+O、单活跃 Turn、pending 容量 1、自动消费、重复提交提示、Ctrl+C 清理和 batched render
- [ ] **T6.10** `src/tui/index.tsx`:导出 `renderApp()`

**Phase 6 Done 标志**:能启动 TUI,流式看到 token,能看到工具调用。

---

## Phase 7 — 集成 + 验收(2 天)

- [ ] **T7.1** `src/index.ts`:CLI 入口,流程 = 校验 env/model → 初始化 LlmClient → 注册 6 工具 → 构建稳定 system prompt → 启动 TUI;用户提交后运行 Agent Turn
- [ ] **T7.2** 端到端测试 `tests/e2e/demo.test.ts`:用脚本注入用户输入,验证完整闭环(可 mock LLM 加快)
- [ ] **T7.3** 跑 `pnpm test:coverage`,确认 ≥ 80%
- [ ] **T7.4** 跑 `pnpm lint`,确认 0 警告
- [ ] **T7.5** 跑 `pnpm typecheck`,确认 0 报错
- [ ] **T7.6** 手动跑 §1 Demo 场景,确认 5 步全部成功
- [ ] **T7.7** 写 `README.md` 的"使用截图"段(用 `asciinema` 录制)
- [ ] **T7.8** 逐条对照 `CHECKLIST.md` 打勾
- [ ] **T7.9** 实现 `tests/performance/measure.ts`:预热 5 次、采集 30 次、nearest-rank P95;本地 mock 指标与真实 API 首 token 指标分开输出
- [ ] **T7.10** 在 Windows、Linux、macOS CI 或等价环境运行跨平台用例;命令 fixture 使用 `node -e`,不使用 `ls` / `sleep` / `false`
- [ ] **T7.11** e2e 工程边界:两轮消息顺序、一个 pending message、首事件后断流不重放工具、Ctrl+C 无残留 busy、Bash 看不到 API Key、上下文超限可恢复

**Phase 7 Done 标志**:所有勾选框打勾,DoD 全部满足。

---

## 总览

| Phase | 范围 | 工作日 | 累计 |
|-------|------|--------|------|
| 1 | 脚手架 | 1 | 1 |
| 2 | LLM 客户端 | 2 | 3 |
| 3 | 6 工具 + 注册表 | 3 | 6 |
| 4 | Agent Loop | 3 | 9 |
| 5 | 权限 P1+P3 | 1 | 10 |
| 6 | TUI | 3 | 13 |
| 7 | 集成 + 验收 | 2 | 15 |

## 风险与备选

| 风险 | 备选方案 |
|------|---------|
| Anthropic API 配额限制 | 切换到 `claude-haiku-4-5` 调试 |
| Ink / shell 在不同平台行为不一致 | Windows、Linux、macOS 使用同一组 Node 命令 fixture;平台差异测试不得跳过 |
| `EditFile` 大文件性能 | M1 限制文件 < 1MB |
| Ripgrep 依赖 | Grep 工具 fallback 到纯 Node `fs.readFile` 遍历 |

## 关键里程碑

- **Day 3** = LLM 客户端能流式调用
- **Day 6** = 6 工具能单独跑通
- **Day 9** = Agent Turn / ReAct Loop 单测全过
- **Day 13** = TUI 能流式渲染
- **Day 15** = Demo 场景全部跑通,M1 完成
