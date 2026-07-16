# ContextWeftCode Agent — 软件需求规格说明(SRS)

> 项目代号:**ContextWeftCode**
> 文档类型:Software Requirements Specification(SRS)/ PRD
> 文档版本:v1.0
> 修订日期:2026-07-12
> 维护者:ContextWeftCode Team
> 参考来源:[MewCode 课程介绍](https://www.xiaolincoding.com/project/mewcode.html)(仅作需求输入,非实现依据)

---

## 1. 项目背景与目标

### 1.1 背景
商业 CLI Coding Agent(Claude Code 等)已显著提升开发者效率,但在以下场景存在局限:
- **可定制性弱**:权限策略、记忆行为、工具集合难以按团队调整
- **数据可控性差**:代码与对话外发到不可审计的服务
- **协议锁定**:难以挂接自研工具 / 私有模型

ContextWeftCode 旨在提供一个**开源、可扩展、可自托管**的替代方案。项目采用
**TypeScript-first** 路线,先完成并稳定 TypeScript 产品能力,再评估 Python / Go / Java 行为复刻,
把"工具 + 记忆 + 权限 + 多 Agent"作为一等公民。

### 1.2 目标(Goals)
- **G1**:在终端提供类 Claude Code 的交互体验(流式 + 多轮)
- **G2**:支持内置 6 工具 + MCP 外部工具的标准编程工具集
- **G3**:实现 ReAct 范式的 Agent Loop,具备自主规划 / 纠错能力
- **G4**:通过 5 层权限防御,支持企业级部署
- **G5**:支持 SubAgent / Worktree / Agent Teams 三种协作范式
- **G6**:TypeScript 版本完整稳定后,再以同一契约验证 Python / Go / Java 行为一致性

### 1.3 成功指标(SMART)
| ID | 指标 | 目标值 | 度量方式 |
|----|------|--------|----------|
| K1 | TUI 首 token 延迟 | < 500 ms | P95,8K 上下文 |
| K2 | 启动到可输入耗时 | < 1.0 s | P95,冷启动 |
| K3 | Agent Loop 单步往返 | < 2.0 s | P95,含工具调用 |
| K4 | 6 工具单元测试覆盖率 | ≥ 80% | 语言级覆盖率 |
| K5 | 四语言接口一致性 | 100% | 同一 e2e 用例在四语言下通过 |
| K6 | 危险命令拦截率 | 100% | 内置危险清单 0 漏放 |

---

## 2. 范围与非范围

### 2.1 In Scope(本版本交付)
- 15 项核心功能模块(见第 5 章)
- TypeScript 完整实现;Python / Go / Java 属于 TypeScript 版本完成后的后续评估范围
- TUI 终端交互(Ink / Bubble Tea / Textual / JLine)
- Anthropic Messages 协议作为首个 LLM 接入协议,通过 Provider Profile 支持 Anthropic、GLM、DeepSeek、MiniMax
- MCP 协议接入(STDIO / HTTP)
- Spec 开发模式三件套(`spec.md` / `tasks.md` / `checklist.md`)

### 2.2 Out of Scope(本版本不交付)
- GUI / Web UI
- 移动端 / 桌面应用
- OpenAI-compatible 等第二协议、运行中模型切换、自动路由与跨 Provider 故障转移
- 云托管 / SaaS 服务
- 视觉化 Agent 编排

---

## 3. 用户角色与典型场景

### 3.1 角色
| 角色 | 描述 | 主要诉求 |
|------|------|----------|
| **DevSolo** | 独立开发者 | 快速完成代码读写、Bug 定位、重构 |
| **DevLead** | 团队技术负责人 | 用 SubAgent / Teams 拆分复杂任务 |
| **SecOps** | 安全 / 合规工程师 | 通过 Hook + 权限策略做审计拦截 |
| **Contributor** | 第三方贡献者 | 通过 Skill / MCP 扩展工具集 |
| **Learner** | 学习 Agent 原理的开发者 | 读源码、做练习、面试准备 |

### 3.2 典型场景(Use Case)
- **UC-01**:用户输入"重构 auth 模块,改为 RBAC",Agent 自主拆解、调用工具、产出 diff
- **UC-02**:用户用 `/commit` 命令自动生成 commit message
- **UC-03**:用户通过 Skill 装载"代码审查"技能包,自动审查 PR
- **UC-04**:用户启动 Plan 模式,Agent 先列计划,确认后再执行
- **UC-05**:Lead 把任务拆给 3 个 SubAgent 并行,自动汇总
- **UC-06**:SecOps 配置 Hook,所有 Bash 调用前审计命令白名单

---

## 4. 架构概览

### 4.1 5 层架构

```
┌─────────────────────────────────────────────────────────────────┐
│ L1 交互层  TUI / Slash Command / Skill Loader / 对话管理 │
├─────────────────────────────────────────────────────────────────┤
│ L2 引擎层 Core  Agent Loop / LLM Client / SubAgent / │
│                     Agent Teams / Plan Mode │
├─────────────────────────────────────────────────────────────────┤
│ L3 工具层  内置 6 工具 / MCP Client / Hook Bus │
├─────────────────────────────────────────────────────────────────┤
│ L4 记忆层  上下文窗口 / 压缩器 / 长期记忆(项目级 + 用户级)│
├─────────────────────────────────────────────────────────────────┤
│ L5 安全层  权限闸门 / Worktree 隔离 / 工具过滤器 │
└─────────────────────────────────────────────────────────────────┘
```

### 4.2 目标语言栈映射(TypeScript 完成后再评估其他语言)
| 层 | TypeScript | Python | Go | Java |
|----|------------|--------|----|------|
| L1 交互 | Ink / blessed | Textual | Bubble Tea | JLine / Lanterna |
| L2 引擎 | Node 20+ | asyncio | goroutine | virtual threads(21+)|
| L3 工具 | child_process | subprocess | os/exec | ProcessBuilder |
| L4 记忆 | SQLite / FS | SQLite / FS | BoltDB / FS | SQLite / FS |
| L5 安全 | vm/sandbox | RestrictedPython | os.Root | JDK SecurityManager |

---

## 5. 功能需求(Functional Requirements)

> 优先级:**M** = Must(MVP 必交付)/ **S** = Should(第二阶段)/ **C** = Could(后续扩展)
> 语言优先级:**P1** = 首个实现版本 / **P2** = 第二批 / **P3** = 仅接口预留

### FR-001 终端交互体验(TUI)
- **描述**:系统应在终端提供类 Claude Code 的交互:流式响应、多轮对话、快捷键支持。
- **验收**:
  - 输入框支持多行、回车提交、Shift+回车换行
  - LLM 响应按 token 流式渲染,不阻塞用户输入
  - 历史会话可通过上下方向键回溯
- **优先级**:M / **语言**:TS P1,Python P1,Go P2,Java P2

### FR-002 6 大核心编程工具
- **描述**:系统应内置以下工具:`ReadFile` / `WriteFile` / `EditFile` / `Bash` / `Glob` / `Grep`,均通过 Function Calling 协议暴露。
- **验收**:
  - 每个工具有清晰的 schema(name / description / input_schema / output_schema)
  - 工具调用失败须返回结构化错误(含 `is_recoverable` 字段)
  - 工具执行超时默认 30 s,可配置
  - `Grep` 支持正则、文件类型过滤、上下文行数
- **优先级**:M / **语言**:四语言均 P1

### FR-003 Agent Loop 主循环
- **描述**:系统应实现 ReAct 范式主循环:`Think → Act → Observe → Think`,终止条件为模型返回不再包含 `tool_use`。
- **验收**:
  - 单步状态可序列化,支持断点恢复
  - 最大循环步数可配(默认 50)
  - 检测到死循环(同工具连续 N 次)自动终止并报告
  - 工具执行异常不中断整个 Loop,转交下轮由 LLM 决策
- **优先级**:M / **语言**:四语言均 P1

### FR-004 MCP 协议接入
- **描述**:系统应作为 MCP 客户端,通过 STDIO / Streamable HTTP 两种 transport 接入外部 MCP
  服务器的工具列表;旧 HTTP+SSE 仅用于历史兼容,当前产品不实现。
- **验收**:
  - 配置文件声明 MCP servers,启动时连接并拉取 tool list
  - 支持自动监听和显式命令触发动态 reload(配置变更后无需重启)
  - MCP 工具与内置工具统一走 Function Calling schema
- **优先级**:S / **语言**:TS P1;其他语言在 TS 完整版后评估

### FR-005 Skill 技能包系统
- **描述**:系统应支持加载以 `SKILL.md` 为入口、可附带 `resources/` 的 Skill 包。
- **验收**:
  - Skill 路径:用户级 `~/.contextweft/skills/` + 项目级 `.contextweft/skills/`
  - 启动时只发现 name/description,正文仅在激活后进入 internal extension context
  - 支持 `/skill use <name>` 和 LLM `UseSkill` 工具按需装载
  - Skill 资源读取限制在该 Skill 的 `resources/` 目录
- **优先级**:S / **语言**:TS P1;其他语言在 TS 完整版后评估

### FR-006 Slash Command 框架
- **描述**:系统应支持内置 + 用户自定义 `/command` 斜杠命令,如 `/help`、`/commit`、`/review`。
- **验收**:
  - 命令注册走统一接口 `registerCommand(name, handler, schema)`
  - 自定义命令使用 Markdown prompt;项目级命令覆盖用户级命令
  - 内置命令只允许通过项目配置显式授权覆盖
  - 命令参数支持位置参数与命名参数
- **优先级**:S / **语言**:TS P1;其他语言在 TS 完整版后评估

### FR-007 Hook 生命周期钩子
- **描述**:系统应在已有真实生命周期点暴露 Hook。M2 实现 `SessionStart` / `SessionEnd` /
  `PreToolUse` / `PostToolUse`;`PreCompact` / `PostCompact` 随上下文压缩阶段实现。
- **验收**:
  - Hook 配置写在 `settings.json`
  - 支持 shell hook(退出码 0 = 通过,2 = 阻断,其他 = 错误)
  - Hook 输出可追加脱敏 context,但不能静默修改工具参数
  - Hook 默认超时 5 s;PreToolUse 错误时 fail-closed,其他生命周期记录警告后继续
- **优先级**:S / **语言**:TS P1;其他语言在 TS 完整版后评估

### FR-008 5 层纵深权限防御
- **描述**:系统应通过 5 层权限闸门防御风险操作。权限闸门使用 P1-P5 编号,避免与 §4.1 系统架构层 L1-L5 混淆。
- **验收**(5 层定义):
  - P1 工具白名单:未注册工具直接拒绝
  - P2 路径沙箱:写入路径必须在工作区或显式 allowlist
  - P3 命令审计:`Bash` 工具执行前匹配危险模式(`rm -rf /` / `sudo` / `curl | sh` 等)
  - P4 用户确认:危险操作必须显式 `--yes` 或交互式 y/N
  - P5 Worktree 隔离:SubAgent 默认在隔离 worktree 执行
- **优先级**:M / **语言**:四语言均 P1

### FR-009 上下文压缩 + Token 管理
- **描述**:系统应对长会话自动压缩,保留关键决策与最近 N 轮。
- **验收**:
  - 触发条件:token 用量 > 80% 模型窗口
  - 压缩策略:摘要 + 工具调用结果截断 + 旧对话归档
  - 压缩失败回退到硬截断
  - 实时显示当前 token 用量进度条
- **优先级**:S / **语言**:四语言均 P1

### FR-010 跨会话记忆系统
- **描述**:系统应提供项目级 + 用户级两级长期记忆。
- **验收**:
  - 记忆存储:Markdown 文件 + 索引(便于 grep / 编辑)
  - 写入:显式 `/remember` 命令或 Hook 自动提取
  - 读取:每次启动自动注入 System Prompt
  - 路径:用户级 `~/.contextweft/memory/`、项目级 `.contextweft/memory/`
- **优先级**:S / **语言**:TS P1,Python P1,Go P2,Java P2

### FR-011 SubAgent 子任务分发
- **描述**:主 Agent 应能把任务委派给子 Agent 并行执行。
- **验收**:
  - 子 Agent 独立上下文窗口
  - 子 Agent 结果汇总回主 Agent,自动续写对话
  - 支持并发上限(默认 3)
  - 子 Agent 异常不阻塞主 Agent
- **优先级**:S / **语言**:TS P1,Python P1,Go P2,Java P3

### FR-012 Git Worktree 并行隔离
- **描述**:并行 SubAgent 应自动放入独立 Git worktree,避免冲突。
- **验收**:
  - 自动检测当前 git 仓库,有 git 时启用 worktree
  - 任务结束后可自动 merge / rebase 到主分支
  - 非 git 环境回退到独立目录隔离
- **优先级**:C / **语言**:TS P1,Python P1,Go P2,Java P3

### FR-013 Agent Teams 多 Agent 团队
- **描述**:系统应支持组建长期协作的 Agent 团队,带角色与共享上下文。
- **验收**:
  - Team 配置声明角色(如 `Planner` / `Coder` / `Reviewer`)
  - 团队成员可跨会话复用记忆
  - 团队消息总线支持广播 / 点对点
  - 单成员失活不影响其他成员
- **优先级**:C / **语言**:TS P1,Python P2,Go P3,Java P3

### FR-014 Plan 模式(规划后执行)
- **描述**:系统应提供"先列计划、用户确认后再执行"的 Plan 模式,Agent 只读分析并产出步骤计划,经用户 `approve` 后才进入执行 Loop。
- **验收**:
  - 进入 Plan 模式后,所有写类工具(WriteFile / EditFile / Bash 写操作)被禁用,只读工具仍可用
  - 计划以结构化步骤列表呈现,每步注明:目标工具、依赖步骤、预计影响文件
  - 用户可对单步 approve / skip / 编辑后再 approve
  - 计划可保存为 `.contextweft/plan/<id>.md` 供后续会话复用
  - 退出 Plan 模式后,原始 Loop 上下文不丢失
- **优先级**:S / **语言**:TS P1,Python P1,Go P2,Java P2

### FR-015 会话持久化
- **描述**:系统应将会话状态(对话历史、Agent Loop 步进状态、压缩归档)序列化到磁盘,支持进程退出后重启恢复。
- **验收**:
  - 会话文件位置:用户级 `~/.contextweft/sessions/<id>.jsonl`,含校验和
  - 写入策略:每步完成后追加,崩溃可恢复到最后一致状态
  - 重启时支持 `--resume <id>` 加载并续写
  - 会话可被标记为只读归档(防误改)
  - 过期会话(默认 30 天)自动归档,可在 settings 中配置
- **优先级**:S / **语言**:TS P1,Python P1,Go P2,Java P2

---

## 6. 非功能需求(Non-Functional Requirements)

| 类别 | ID | 指标 | 目标值 |
|------|----|------|--------|
| **性能** | NFR-P-1 | 冷启动到可输入 | < 1.0 s |
| | NFR-P-2 | 首 token 延迟 | < 500 ms |
| | NFR-P-3 | Agent Loop 单步 | < 2.0 s |
| | NFR-P-4 | 内存占用(P95) | < 300 MB |
| **安全** | NFR-S-1 | API Key 管理 | 应用仅从进程环境读取,不主动持久化、不写日志、不提交仓库;本地 `.env` 仅可作为被忽略的开发态注入方式 |
| | NFR-S-2 | 危险命令漏放 | 0 |
| | NFR-S-3 | 沙箱逃逸 | 0(覆盖已知 CVE 模式) |
| | NFR-S-4 | 审计日志 | 所有工具调用可追溯 |
| **可用性** | NFR-U-1 | 快捷键 | 类 vim / readline 兼容 |
| | NFR-U-2 | 错误恢复 | 工具失败可重试,可降级 |
| | NFR-U-3 | 国际化 | 中 / 英双语提示文案 |
| **可维护性** | NFR-M-1 | Core 与 LLM SDK 解耦 | Core 不直接 import 具体 SDK |
| | NFR-M-2 | 单元测试覆盖率 | ≥ 80% |
| | NFR-M-3 | 关键路径 e2e 覆盖 | 100% |
| **可移植性** | NFR-PT-1 | 操作系统 | Linux / macOS / Windows |
| | NFR-PT-2 | 四语言行为一致 | 同一 e2e 用例通过 |

---

## 7. 约束(Constraints)

### 7.1 技术栈约束
- **运行时版本下限**:Node.js 20+ / Python 3.11+ / Go 1.22+ / JDK 21+
- **LLM 接入**:v1.0 首批支持 Anthropic、GLM、DeepSeek、MiniMax,统一使用 Anthropic Messages 协议;Core 仅依赖 `LlmClient`
- **终端协议**:ANSI / VT100 兼容,Windows Terminal + WSL 验证

### 7.2 协议约束
- **Function Calling**:M1 内部工具契约保持 SDK 无关,由 Anthropic protocol adapter 转换为 Messages tools/content blocks
- MCP 使用官方 TypeScript SDK v1.x 协商协议版本,仅实现 STDIO 与 Streamable HTTP;SDK v2 稳定后
  通过独立 Spec 评估迁移
- 内部 IPC 使用 JSON-RPC 2.0(便于多语言子进程协作)

### 7.3 合规约束
- 不内置任何规避版权 / DRM 的工具
- 不读取 / 转发用户未授权的凭据
- 所有外部网络请求须在审计日志留痕

### 7.4 开发流程约束
- 每个模块须先有 `spec.md` → `tasks.md` → `checklist.md`
- 项目根必须含 `CLAUDE.md` 项目指令
- 提交前须通过 lint + 单测 + e2e

---

## 8. 里程碑与交付计划

| 里程碑 | 范围 | 语言 | 验收 |
|--------|------|------|------|
| **M0** 脚手架 | 仓库结构 + Spec 三件套 + CLAUDE.md + CI | TS | 空仓库可跑通构建 |
| **M1** MVP | FR-001 基础 TUI / FR-002 / FR-003 运行期主循环 / FR-008(P1+P3) / Anthropic Messages 四 Provider Profile | TS P1 | 任选一个已配置 Provider 跑通终端最小闭环;不含历史回溯与跨进程恢复 |
| **M2** 扩展运行时 | FR-004 MCP / FR-005 Skill / FR-006 Slash / FR-007 Hook | TS | Slash 加载 Skill,Agent 调 MCP 工具并经过 Hook |
| **M3** 安全 / 连续性 | FR-008(P2+P4) / FR-009 / FR-010 / FR-014 / FR-015 | TS | 长会话、恢复、Plan 和权限确认闭环 |
| **M4** 多 Agent 隔离 | FR-011 SubAgent / FR-012 Worktree / FR-008(P5) | TS | 3 并发子任务在隔离 worktree 跑通 |
| **M5** Teams / TS 完整版 | FR-013 Agent Teams + TypeScript 产品硬化 | TS | 团队配置、跨会话复用及完整 TS DoD |
| **M6+** 多语言评估 | TypeScript 完成后评估 Python / Go / Java 行为复刻 | TS 完成后评估 | 是否启动由 TS 完整版质量与维护成本决定 |

### 8.1 M1 工程边界

M1 以“可靠跑通单进程、内存态最小闭环”为目标。以下能力属于最小闭环的正确性要求,必须在 M1 实现:

- 稳定 system prompt 与动态运行时上下文分离;工具定义只通过 Function Calling schema 提交
- 单会话只运行一个 Agent Turn,运行期间最多缓存一条待发送消息
- LLM 仅在收到首个流事件前自动重试;流开始后不得重放 Turn 或已执行工具
- LLM 连续 120 秒无原始 stream event 时 Abort 当前请求;任一 event 重置计时,不限制响应总时长
- 单个 Anthropic protocol adapter 支持四个 Provider Profile;模型和 Provider 只在启动时选择,不进入 Agent Loop
- WriteFile / EditFile / Bash 视为非幂等操作,不得自动重试
- 文件路径统一相对会话 cwd 规范化;Bash 子进程移除敏感环境变量并限制输出
- 用户取消通过同一 AbortSignal 传播到 LLM、工具和子进程,结束后不得残留 busy 状态
- 模型返回上下文超限时转换为明确、可恢复错误,不在 M1 内实现估算或压缩

M1 不实现 Prompt Cache、token 预估、上下文压缩、会话持久化、P2/P4/P5、Skill、Memory、Hook、OpenAI-compatible 等第二协议、运行中模型切换或自动路由。后续能力复用现有 `LlmClient`、Prompt 构建函数、`PermissionChecker` 和 `AgentStepSnapshot` 扩展;禁止为尚无 M1 消费者的能力预建空壳框架。

---

## 9. 风险与依赖

| ID | 风险 | 等级 | 缓解措施 |
|----|------|------|----------|
| R1 | Anthropic Messages 兼容实现存在内容块、认证和错误体差异 | 高 | 单协议 adapter + Provider Profile;四家使用同一离线契约测试,真实 API 测试发现漂移后只加最小特例 |
| R2 | MCP 生态成熟度不足 | 中 | 优先用官方 SDK,自实现降级路径 |
| R3 | 沙箱 / 权限不可靠 | 高 | 多层防御 + 默认 deny |
| R4 | 四语言一致性维护成本 | 中 | 同一 e2e suite 跨语言跑,差异定位到接口 |
| R5 | Token 成本失控 | 中 | 默认压缩 + 用户可见用量 |
| R6 | Worktree 在 Windows 下兼容性 | 低 | Windows 环境回退到目录隔离 |

---

## 10. 完整产品验收标准(Definition of Done)

> 本节用于完整产品版本验收,不是 M1 的完成条件。M1 仅按 §8 的里程碑范围和 `docs/M1/CHECKLIST.md` 验收。

- [ ] 所有 FR(M 级)实现 + 单测 + e2e 通过
- [ ] NFR 所有指标达到目标值
- [ ] Spec 三件套完整且与实现一致
- [ ] `CLAUDE.md` 反映最新架构
- [ ] 危险命令清单 100% 覆盖回归
- [ ] 至少 1 个 MCP server + 1 个 Skill + 1 个 Hook 真实跑通的示例
- [ ] **文档 / 教程可读性优先**:每个 FR 对应有 spec.md,关键流程有 README + 示例命令,新人按文档可在 30 分钟内跑通 MVP

---

## 11. 术语表

| 术语 | 含义 |
|------|------|
| **Agent Loop** | Agent 主循环,Think-Act-Observe 循环 |
| **ReAct** | Reason + Act 推理范式 |
| **MCP** | Model Context Protocol,Anthropic 主推的工具上下文协议 |
| **Function Calling** | LLM 调用结构化工具的协议 |
| **TUI** | Terminal User Interface |
| **Worktree** | Git 提供的并行分支工作目录 |
| **SubAgent** | 主 Agent 委派的子任务 Agent |
| **Agent Teams** | 长期协作的多 Agent 团队 |
| **Skill** | prompt + 工具 + 资源的可装载包 |
| **Hook** | 生命周期事件回调 |
| **Spec 三件套** | spec.md / tasks.md / checklist.md |
| **Vibe Coding** | 全程 AI 辅助编程的开发模式 |

---

## 附录 A:模块优先级总表

| 优先级 | 模块 |
|--------|------|
| **M(Must)** | FR-001 / FR-002 / FR-003 / FR-008 |
| **S(Should)** | FR-004 / FR-005 / FR-006 / FR-007 / FR-009 / FR-010 / FR-011 / FR-014 / FR-015 |
| **C(Could)** | FR-012 / FR-013 |

## 附录 B:四语言实现优先级总表

| 模块 | TS | Python | Go | Java |
|------|----|----|----|------|
| FR-001 | P1 | P1 | P2 | P2 |
| FR-002 | P1 | P1 | P1 | P1 |
| FR-003 | P1 | P1 | P1 | P1 |
| FR-004 | P1 | P1 | P2 | P2 |
| FR-005 | P1 | P1 | P1 | P1 |
| FR-006 | P1 | P1 | P2 | P2 |
| FR-007 | P1 | P1 | P2 | P2 |
| FR-008 | P1 | P1 | P1 | P1 |
| FR-009 | P1 | P1 | P1 | P1 |
| FR-010 | P1 | P1 | P2 | P2 |
| FR-011 | P1 | P1 | P2 | P3 |
| FR-012 | P1 | P1 | P2 | P3 |
| FR-013 | P1 | P2 | P3 | P3 |
| FR-014 | P1 | P1 | P2 | P2 |
| FR-015 | P1 | P1 | P2 | P2 |
