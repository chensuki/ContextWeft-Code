# ContextWeftCode M2 验收交接

生成时间：2026-07-16（Asia/Shanghai）

## 1. 当前结论

M2 TypeScript 生产实现与本地门禁已经完成本轮问题审计和全部已确认修复，但
**尚未完成正式验收**。剩余四项外部验收是：

- J.1：GitHub Actions Windows、Linux、macOS 真实运行；
- J.2：Node.js 20 / 当前 LTS matrix 真实通过；
- J.3：真实 CI frozen install、typecheck、lint、test、coverage jobs 通过；
- J.10：上述项目通过后填写验收日期、验收人和发布 tag。

权威范围和状态：

- `docs/M2/SPEC.md`：M2 行为规格；
- `docs/M2/TASKS.md`：开工时冻结的实施步骤，不作为完成台账；
- `docs/M2/CHECKLIST.md`：实际验收状态；
- `docs/M2/DEVELOPMENT-ISSUES-AUDIT.md`：`m2开发问题.md` 的逐项审计与分类；
- `docs/ContextWeftCode-need.md`：完整项目需求。

## 2. Git 状态

- 整改分支：`codex/m2-dev-issues`；
- 基线：`dev` 的 `82f0b1d`；
- 不在文档中冻结最终 HEAD，交接时运行 `git rev-parse HEAD` 获取；
- 修复在 `.worktrees/m2-dev-issues` 隔离 worktree 中完成，未修改主工作区中的用户文件。

## 3. 本次审核整改

### generation 与生产 TUI

- candidate 只在真正激活时更新 session，pending/superseded generation 不再提前停用 Skill；
- runtime 发布不可变 revision、notice 和脱敏 `lastReloadError`，TUI 通过订阅自动刷新；
- 生产入口向 TUI 注入当前 generation 的 Command、Skill、Hook 和 MCP 安全投影；
- Markdown Slash Command 在生产路径本地解析，不再误发给 LLM；
- TUI 使用有序 stream item，文本与 ToolCall 按真实到达顺序展示。

### Hook 安全边界

- Hook stdin 在 ToolRegistry 和进程写入边界双重执行凭据脱敏；
- Pre/Post Hook context 在写入 ToolResult、进入 LLM 前再次脱敏；
- stdout/stderr 在流式读取阶段分别执行 64KiB 上限；
- stderr 被持续消费但不保留，避免 pipe 阻塞和秘密泄漏；
- 超限立即终止 Hook 进程树并返回通用 `invalid-output` 错误。

### SessionStart context

- SessionStart context 独立于 active Skill body 保存；
- 保存前执行凭据脱敏；
- 后续 Turn 作为 internal、untrusted extension context 注入；
- reload 不重复执行 SessionStart，也不会因 Skill 移除而丢失该 context。

### MCP lifecycle

- STDIO env 模板在 transport 边界正确展开；
- 每个 Server 使用“规范化配置 + 已解析凭据”的 SHA-256 指纹判断复用；
- 指纹和公开 identity 不包含可逆凭据；
- manager wrapper 使用逐 Server 引用计数，共享 Client 只关闭一次；
- 凭据或配置变化会创建新 Client；
- allowTools/denyTools 引用未知工具时 candidate 失败，与 SPEC/CHECKLIST 对齐；
- transport 连接失败仍保持单 Server 故障隔离。
- `/mcp status` 保留 original/local 工具名映射，并在 manager 公开边界二次脱敏；
- resource/resource-link 保留 URI、name、MIME、description 等安全元数据，不读取正文。

### Agent Loop 与进程清理

- 空 assistant response 和非法 `maxSteps` 作为可恢复协议错误处理；
- Tool Hook 适配器、SessionEnd 和 MCP shutdown 正确传递/等待取消；
- Windows `taskkill /T` 被等待，POSIX 使用进程组终止，fallback 始终保持 best-effort；
- Windows `Bash` 工具显式使用 Git for Windows Bash，不回退到 cmd、PowerShell 或 WSL；
- Hook 仍使用当前平台 shell，避免改变 SPEC 语义并满足 no-op Hook 性能预算。

### LLM stream idle timeout

- 连续 120 秒没有原始 provider stream event 时 Abort SDK 请求；
- 任一原始 event 都重置计时，持续活跃的长响应没有总时长限制；
- 第一个原始 event 前的 timeout 可由既有 pre-stream retry 处理；
- 见过任一原始 event 后 timeout 不可重试，即使该 event 没有对外投影；
- 用户 cancel reason 优先，不会被 idle timeout 改写。

### generation 与性能

- pending generation 在 30 秒后强制接管并关闭旧 MCP manager；
- 强制 drain 与 runtime close 会 Abort 所有仍固定在旧 generation 的 Turn；
- stale lease 后续释放保持幂等；
- 性能预算超标时 `performance:extensions` 返回非零退出码；
- no-op Hook 基准使用 shell 内建 no-op，排除用户程序启动时间。

## 4. 本地复核命令

2026-07-16 在 Windows / Node.js 当前工作环境完成一次全新复核：

- `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm lint`：通过；
- `pnpm test`：516 passed，4 skipped；
- `pnpm test:coverage`：statements 88.14%、branches 78.93%、functions 90.65%、lines 90.29%；
- `pnpm performance:local`：runtime assembly P95 0.2512ms，本地 mock loop P95 0.0481ms；
- `pnpm performance:extensions`：runtime assembly P95 0.0819ms、generation build P95
  0.0092ms、Hook overhead P95 42.9672ms，全部低于预算。

复核命令如下：

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm test:coverage
pnpm performance:local
pnpm performance:extensions
git diff --check
```

真实 LLM 集成测试不属于默认离线门禁，需要显式配置环境变量并运行：

```bash
pnpm test:integration
```

不得把 `.env`、API Key 或真实 MCP/LLM 凭据提交到仓库。

## 5. 正式验收步骤

1. 推送修复分支并触发 GitHub Actions；
2. 检查三种 OS、Node 20/24 和 coverage job；
3. 若全部绿色，将 CHECKLIST J.1/J.2/J.3 改为 `[x]`；
4. 填写 CHECKLIST 验收签字、日期和发布 tag；
5. 再将 AGENTS.md/CLAUDE.md 阶段状态改为“正式验收完成”。
