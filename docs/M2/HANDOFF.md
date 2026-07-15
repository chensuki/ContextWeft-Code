# ContextWeftCode M2 验收交接

生成时间：2026-07-15（Asia/Shanghai）

## 1. 当前结论

M2 TypeScript 生产实现与本地门禁已经完成审核整改，但**尚未完成正式验收**。剩余验收项是：

- J.1：GitHub Actions Windows、Linux、macOS 真实运行；
- J.2：Node.js 20 / 当前 LTS matrix 真实通过；
- J.3：真实 CI frozen install、typecheck、lint、test、coverage jobs 通过；
- J.10：上述项目通过后填写验收日期、验收人和发布 tag。

权威范围和状态：

- `docs/M2/SPEC.md`：M2 行为规格；
- `docs/M2/TASKS.md`：开工时冻结的实施步骤，不作为完成台账；
- `docs/M2/CHECKLIST.md`：实际验收状态；
- `docs/ContextWeftCode-need.md`：完整项目需求。

## 2. Git 状态

- 整改分支：`codex/m2-audit-fixes`；
- 基线：`dev` 的 `a00e43b`；
- 不在文档中冻结最终 HEAD，交接时运行 `git rev-parse HEAD` 获取；
- 原 `dev` 工作区中的未跟踪 HANDOFF 由 worktree 隔离保护，合并时需要用本文件替换旧副本。

## 3. 本次审核整改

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

### generation 与性能

- pending generation 在 30 秒后强制接管并关闭旧 MCP manager；
- 强制 drain 与 runtime close 会 Abort 所有仍固定在旧 generation 的 Turn；
- stale lease 后续释放保持幂等；
- 性能预算超标时 `performance:extensions` 返回非零退出码；
- no-op Hook 基准使用 shell 内建 no-op，排除用户程序启动时间。

## 4. 本地复核命令

2026-07-15 在 Windows / Node.js 当前工作环境完成一次全新复核：

- `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm lint`：通过；
- `pnpm test`：489 passed，4 skipped；
- `pnpm test:coverage`：statements 87.53%、branches 78.68%、functions 89.94%、lines 89.67%；
- `pnpm performance:local`：runtime assembly P95 0.276ms，本地 mock loop P95 0.045ms；
- `pnpm performance:extensions`：runtime assembly P95 0.233ms、generation build P95 0.0155ms、Hook overhead P95 34.325ms，全部低于预算。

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
