# M2 TypeScript Extension Runtime — 验收清单

> 使用方式：完成一项后打 `[x]`；失败项打 `[!]` 并紧邻记录复现命令、环境和问题。
> 只有 A–J 全部通过，M2 才能标记完成。

## A. 工程与回归

- [ ] **A.1** `@modelcontextprotocol/sdk` 为 v1.x，未安装 v2 alpha 包
- [ ] **A.2** `ajv`、`yaml`、MCP SDK 已登记在 `package.json`、AGENTS.md、CLAUDE.md
- [ ] **A.3** `pnpm install --frozen-lockfile` 成功，无 peer dependency 错误
- [ ] **A.4** `pnpm typecheck` 0 错误
- [ ] **A.5** `pnpm lint` 0 警告
- [ ] **A.6** `pnpm test` 全部通过，默认不加载 `.env`、不访问真实 LLM/MCP 服务
- [ ] **A.7** `pnpm test:coverage` 达到 lines/functions/statements ≥ 80%、branches ≥ 70%
- [ ] **A.8** 所有 M1 单测和 e2e 继续通过
- [ ] **A.9** 所有源文件 ≤ 800 行、函数 ≤ 50 行，无 `any`、裸 `console.*`、TODO/FIXME
- [ ] **A.10** `src/core` 和 Agent Loop 不导入 MCP SDK、YAML、AJV transport 实现

## B. ToolRegistry 与 generation

- [ ] **B.1** 内置 Zod 与 MCP AJV validator 暴露同一 `ToolInputValidator` 契约
- [ ] **B.2** AJV 使用 JSON Schema 2020-12，错误不回显完整 input
- [ ] **B.3** `ToolRegistryBuilder.build()` 返回复制 Map 的不可变 view
- [ ] **B.4** 旧 view 不会看到新 generation 增加或移除的工具
- [ ] **B.5** P1 以当前 view 实际成员为准，不使用启动时冻结的白名单
- [ ] **B.6** P3 仍只审计本地 Bash，M1 八条危险模式回归通过
- [ ] **B.7** 重复工具名错误包含两个 source ID，但不包含工具 input
- [ ] **B.8** Agent Turn 获取 lease 后，整轮 schemas、MCP Client 和 Hook 配置保持同一 generation
- [ ] **B.9** Turn 完成、失败、取消都释放 lease
- [ ] **B.10** 旧 generation drain 最多 30 秒，超时后关闭连接且无残留调用

## C. 配置与安全模板

- [ ] **C.1** 用户级 `~/.contextweft/settings.json` 与项目级 `.contextweft/settings.json` 可独立缺失
- [ ] **C.2** 项目级 MCP/Hook ID 采用整条覆盖，不发生安全字段深合并
- [ ] **C.3** `schemaVersion` 缺失或不是 1 时 fail-fast
- [ ] **C.4** Command/Skill/MCP/Hook ID 只接受 `^[a-z0-9][a-z0-9_-]{0,63}$`
- [ ] **C.5** env 模板只接受 `${UPPER_SNAKE_CASE}`，缺失/空值失败
- [ ] **C.6** env 模板拒绝默认值、命令替换和嵌套表达式
- [ ] **C.7** 敏感 Header 和敏感 STDIO env 不允许明文值
- [ ] **C.8** URL 中的 username/password 被拒绝
- [ ] **C.9** 非回环 HTTP 被拒绝；localhost、127.0.0.0/8、::1 可使用 HTTP
- [ ] **C.10** 应用不创建或修改用户 settings、commands、skills 文件
- [ ] **C.11** 展开的 env/Header 值不进入 generation diagnostics、日志、TUI、错误或 snapshot

## D. Slash Command

- [ ] **D.1** 只有第一个非空字符为 `/` 时进入 CommandRouter
- [ ] **D.2** 支持引号、位置参数、`--name value`、`--name=value` 和 `--`
- [ ] **D.3** 未闭合引号、非法名称和缺失模板变量不提交 Agent Turn
- [ ] **D.4** Markdown 模板支持 `{{1}}`、`{{name}}`、`{{args}}`
- [ ] **D.5** Markdown Command 正文超过 64KiB 时拒绝加载
- [ ] **D.6** 项目级命令覆盖用户级同名命令
- [ ] **D.7** 内置命令只有被项目级 `allowCommandOverrides` 显式授权才可覆盖
- [ ] **D.8** 用户级配置不能授权覆盖内置命令
- [ ] **D.9** Markdown Command 只展开 user message，不执行 shell、不直接调用 ToolRegistry
- [ ] **D.10** `/help` 动态列出内置和自定义命令
- [ ] **D.11** `/mcp list|status|reload`、`/skill list|use|disable`、`/hooks status` 返回正确 effect
- [ ] **D.12** running 时只读 status 命令立即显示且不覆盖 pending message
- [ ] **D.13** running 时 `/clear` 被拒绝；idle `/clear` 清空消息和 active Skills
- [ ] **D.14** 自定义命令展开后的消息继续遵守一个 active Turn + 一个 pending message

## E. Skill

- [ ] **E.1** 只加载 `SKILL.md`，不兼容旧 `prompt.md`
- [ ] **E.2** Skill name 与目录名一致，description 必填且 ≤ 500 字符
- [ ] **E.3** Skill 正文 ≤ 64KiB，同层重复 name 使 candidate 失败
- [ ] **E.4** 项目级 Skill 覆盖用户级同名 Skill
- [ ] **E.5** 启动时只注入 name/description 摘要，不注入全部正文
- [ ] **E.6** `/skill use` 与 `UseSkill` 都能激活 Skill
- [ ] **E.7** `UseSkill` 当前 tool result 返回正文，后续 Turn internal context 包含正文
- [ ] **E.8** 重复激活幂等，最多 8 个 active Skills，总正文 ≤ 256KiB
- [ ] **E.9** `/skill disable` 只影响后续 Turn
- [ ] **E.10** reload 删除 active Skill 时自动停用并显示 notice
- [ ] **E.11** reload 修改同名 Skill 时当前 Turn 保持旧正文，下一 Turn 使用新正文
- [ ] **E.12** Skill context 是 internal message，不进入稳定 system prompt 或 TUI 历史
- [ ] **E.13** `ReadSkillResource` 只允许 active Skill 的 `resources/` 内相对路径
- [ ] **E.14** realpath/symlink 逃逸、绝对路径、NUL、非法 UTF-8 被拒绝
- [ ] **E.15** Skill resource 输出 50KiB 有界截断

## F. Hook

- [ ] **F.1** 只实现 SessionStart、SessionEnd、PreToolUse、PostToolUse
- [ ] **F.2** Hook 按 order、ID 稳定排序
- [ ] **F.3** stdin 是单个脱敏 JSON event，stdout 为空或单个 JSON object
- [ ] **F.4** exit 0 放行并可追加 context；exit 2 阻断并返回 reason
- [ ] **F.5** 非 0/2、signal、非法 JSON、超限和 timeout 映射为 Hook error
- [ ] **F.6** PreToolUse block/error 时 fail-closed，工具和后续 Pre/Post Hook 都不执行
- [ ] **F.7** PostToolUse/SessionStart/SessionEnd error 只记录脱敏警告
- [ ] **F.8** Hook 不能修改 tool input，也不能覆盖 P1/P3 拒绝
- [ ] **F.9** 执行顺序为 P1 → input → P3 → Pre → tool → Post → output
- [ ] **F.10** Pre/Post context 按顺序附加到 ToolResult
- [ ] **F.11** stdout/stderr 各限制 64KiB，默认 timeout 5 秒
- [ ] **F.12** Hook 子进程读取不到 API_KEY/TOKEN/SECRET/PASSWORD 类环境变量
- [ ] **F.13** timeout、Abort、SessionEnd 超时后无残留 Hook 子进程
- [ ] **F.14** SessionStart 每次会话只执行一次；reload 不重复执行
- [ ] **F.15** SessionEnd 使用退出时当前 generation，最多等待 5 秒

## G. MCP Client

- [ ] **G.1** STDIO MCP fixture 可连接、listTools、callTool、close
- [ ] **G.2** Streamable HTTP fixture 可连接、listTools、callTool、close
- [ ] **G.3** 不实现或自动回退 legacy SSE
- [ ] **G.4** 每个 Server 独立 Client/Transport，一个失败不影响其他 Server 或内置工具
- [ ] **G.5** Server 状态覆盖 disabled/connecting/ready/error/closing
- [ ] **G.6** status 只显示 ID、transport、工具数量和脱敏错误
- [ ] **G.7** `allowTools` 缺失时允许全部；存在时精确过滤；denyTools 最终优先
- [ ] **G.8** allow/deny 引用不存在工具时 candidate 失败
- [ ] **G.9** 本地工具名使用 `mcp__<serverId>__<toolName>` 或稳定 hash 后缀
- [ ] **G.10** 名称映射冲突导致 candidate 失败，`/mcp status` 可查看映射
- [ ] **G.11** MCP JSON Schema compile 失败时不注册工具
- [ ] **G.12** MCP tool proxy 只通过 ToolRegistryView 执行
- [ ] **G.13** text 与 stable structuredContent 被保留且总量 ≤ 50KiB
- [ ] **G.14** image/audio/blob 不把 base64 写入上下文，只保留有界元数据
- [ ] **G.15** resource/resource-link 只保留 URI/name/MIME 等元数据
- [ ] **G.16** MCP isError、断线、timeout、Abort、协议错误映射正确
- [ ] **G.17** STDIO 子进程环境只加入显式配置，stderr 不裸 inherit
- [ ] **G.18** Streamable HTTP Header 正确发送但不出现在日志/错误/结果
- [ ] **G.19** connect/list 默认 10 秒；call 受 ToolRegistry timeout 和 Abort 控制
- [ ] **G.20** close、reload、cancel、timeout 后无残留 MCP 子进程或 HTTP 请求

## H. Reload 与 TUI

- [ ] **H.1** watcher 覆盖两级 settings、commands、skills 路径
- [ ] **H.2** 300ms debounce 合并重复文件事件
- [ ] **H.3** 目录 rename、删除、重建后 watcher 可恢复
- [ ] **H.4** 自动 reload 与 `/mcp reload` 调用同一个实现
- [ ] **H.5** 同时只保留最新 candidate，旧 candidate 的 MCP Client 被关闭
- [ ] **H.6** candidate 失败时保留当前 generation 并设置脱敏 lastReloadError
- [ ] **H.7** 首次本地配置错误 fail-fast；首次单 MCP 连接失败只标记该 Server error
- [ ] **H.8** running 时 candidate 可准备但必须等 lease 释放后激活
- [ ] **H.9** pending generation 在 pending message 前激活
- [ ] **H.10** reload 不占用或覆盖唯一 pending message
- [ ] **H.11** TUI 显示 generation、reload queued/failed、MCP 状态、active Skill 和 Hook block
- [ ] **H.12** TUI props/state 不包含 Header、env、Skill body、Hook stdin
- [ ] **H.13** `/clear` 保留 MCP 连接/config generation，但清空会话与 active Skill
- [ ] **H.14** watcher/runtime close 后无开放 handle
- [ ] **H.15** 仅复用配置与已解析凭据指纹均未变的 MCP Client；共享连接只 close 一次
- [ ] **H.16** 凭据变化会建立新 MCP Client，指纹、错误和日志不含凭据明文

## I. 组合 e2e 与性能

- [ ] **I.1** Slash → Skill → STDIO MCP → Pre/Post Hook → final answer 完整通过
- [ ] **I.2** Slash → Skill → Streamable HTTP MCP → Pre/Post Hook → final answer 完整通过
- [ ] **I.3** reload 成功后下一 Turn 使用新工具
- [ ] **I.4** reload 失败后旧工具继续可用
- [ ] **I.5** Turn 中 reload 不改变当前 generation
- [ ] **I.6** PreToolUse 阻断后 LLM 收到结构化结果并可继续决策
- [ ] **I.7** 一个 MCP Server 失败时组合闭环可使用其他工具继续
- [ ] **I.8** cancel 后 LLM、MCP、Hook、watcher 都完成清理
- [ ] **I.9** e2e fixture 不读取真实 API Key、不访问真实网络、不写仓库根 `test/`
- [ ] **I.10** 无配置 Extension Runtime 装配 P95 < 100ms（预热 5、采集 30）
- [ ] **I.11** 本地 generation build P95 < 500ms，不包含网络连接
- [ ] **I.12** no-op Hook 框架开销 P95 < 100ms，不包含用户脚本时间

## J. CI、文档与发布

- [ ] **J.1** GitHub Actions 在 Windows、Linux、macOS 运行
- [ ] **J.2** Node.js 20 和当前 LTS matrix 全部通过
- [ ] **J.3** CI 执行 frozen install、typecheck、lint、test；coverage 独立 job 通过
- [ ] **J.4** README 包含 settings、Command、Skill、MCP、Hook、reload 和组合 Demo
- [ ] **J.5** README 明确 HTTP Header 只能引用环境变量，示例不含 secret
- [ ] **J.6** AGENTS.md 与 CLAUDE.md 同步 M2 架构、依赖、命令和安全红线
- [ ] **J.7** 总 SRS、SPEC、TASKS、CHECKLIST 与最终实现一致
- [ ] **J.8** 每个 Phase 有独立 commit，commit message 含 `m2-phaseN`
- [ ] **J.9** `git diff --check` 通过，仓库无 `.env`、secret、fixture runtime 产物
- [ ] **J.10** M2 验收日期、验收人和发布 tag 在全部 A–J 通过后填写

## 验收签字

| 项目 | 状态 |
|------|------|
| A–J 全部完成 | ☐ |
| M1 回归通过 | ☐ |
| STDIO + HTTP 组合 Demo | ☐ |
| 三平台 / Node matrix | ☐ |
| 凭据与进程清理安全验收 | ☐ |

**M2 验收日期：**

**验收人：**
