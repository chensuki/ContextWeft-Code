# M2 开发问题审计

审计日期：2026-07-16（Asia/Shanghai）

审计基线：`dev` / `82f0b1d`

审计输入：工作区根目录的 `m2开发问题.md`、`docs/M2/SPEC.md`、当前实现、现有测试与
`5871e11`、`76aa3e1`、`600921a` 三个近期修复提交。

## 1. 结论

源清单不是 89 个彼此独立的生产 Bug。它混合了重复描述、已修复旧结论、明确设计选择、增强建议、
本地工作区文件和需要产品决策的新需求。按当前代码与 SPEC 复核后，本轮收敛为以下根因组：

| 根因组 | 关联条目 | 本轮动作 |
|---|---|---|
| 生产 TUI 未获得 extension projection/session | 001、045、083 | 修复 |
| generation 激活前提前修改 session | 007、020 | 修复 |
| reload error/notices 没有可观察状态 | 006、013、016、060 | 修复 |
| Hook/SessionEnd AbortSignal 在适配边界丢失 | 010、011、028 | 修复 |
| Windows 进程树终止为 fire-and-forget | 029、047、066 | 修复 |
| Windows `Bash` 实际使用 `cmd.exe` | 025、026 | 修复为 Git for Windows Bash |
| MCP 状态缺映射与二次脱敏 | 004、005、017、018、038、051、052、086 | 修复 |
| Agent Loop 接受空响应/非法步数 | 040、044 | 修复 |
| MCP resource-link 丢失安全元数据 | 068 | 修复 |
| TUI 把文本与工具分开存储，丢失流顺序 | 088、089 | 修复并加确定性回归测试 |
| LLM stream idle timeout 未定义 | 039 | 已确认并实现 120 秒无事件超时 |

## 2. 逐项分类

状态含义：

- `confirmed`：当前代码可复现或直接违反 SPEC；
- `duplicate`：与另一个根因相同；
- `already-fixed`：源清单基于旧代码，当前基线已修复；
- `by-design`：当前行为由 SPEC 或已有边界明确要求；
- `enhancement`：合理改进，但不是当前 M2 规格缺陷；
- `workspace-only`：只涉及被忽略或未跟踪的本地文件；
- `decision-required`：需要新增规格或产品参数后才能实现。

| ID | 状态 | 证据结论 | 修复任务 |
|---|---|---|---|
| M2-DEV-001 | confirmed | `src/index.ts` 只传 runtime；`useExtensions(null)` 会把 Slash 输入交给 LLM。 | Task 3 |
| M2-DEV-002 | by-design | SPEC §6/§7 要求 schema 严格校验；`type:http` 和缺失 `enabled` 是无效配置。 | 不修改 |
| M2-DEV-003 | enhancement | manager 返回的是连接完成后的 generation snapshot；中间连接动画需要新的异步状态模型。 | 后续 UI 规格 |
| M2-DEV-004 | confirmed | SPEC §10.4 明确要求 `/mcp status <server>` 展示 original/local 映射。 | Task 6 |
| M2-DEV-005 | duplicate | 与 038/052 同为 status 边界缺少二次脱敏。 | Task 6 |
| M2-DEV-006 | duplicate | 与 013/060 同为 `lastReloadError` 缺失。 | Task 2/3 |
| M2-DEV-007 | confirmed | `#doReload` 在 candidate 激活前调用 `#reconcileSkills` 并替换 session。 | Task 2 |
| M2-DEV-008 | already-fixed | `76aa3e1` 已让同名 Skill 使用新 generation 正文。 | 回归验证 |
| M2-DEV-009 | by-design | source 成功后、view 构建失败时 manager 仍打开；runtime 的幂等 close 是必要所有权清理。 | 不修改 |
| M2-DEV-010 | confirmed | core 传第三个 signal，但 `adaptHookRunner` 的二参函数把它丢弃。 | Task 4 |
| M2-DEV-011 | confirmed | SessionEnd 的外层 Promise timeout 不会 Abort 底层 Hook runner。 | Task 4 |
| M2-DEV-012 | enhancement | 当前 `GenerationSource` 已是 runtime 测试缝；新增 MCP factory 不是运行期缺陷。 | 不修改 |
| M2-DEV-013 | confirmed | SPEC §7 明确要求脱敏 `lastReloadError`，接口当前没有。 | Task 2/3 |
| M2-DEV-014 | by-design | SPEC §9.2 只定义 `/skill use` 与 `UseSkill`，未定义 `/<skill-name>`。 | 不修改 |
| M2-DEV-015 | enhancement | SPEC 要求动态 `/help`，不要求输入联想面板。 | 后续 UX |
| M2-DEV-016 | duplicate | reload 失败显示问题由 `lastReloadError` 根因覆盖。 | Task 2/3 |
| M2-DEV-017 | confirmed | error detail 存在于 manager status，但未进入 ExtensionStatus。 | Task 6 |
| M2-DEV-018 | confirmed | command/TUI 使用两套不完整摘要，transport/detail/mapping 会丢失。 | Task 6 |
| M2-DEV-019 | by-design | 完全为空的脱敏 context 不携带可用信息；SPEC 不要求为此产生 notice。 | 不修改 |
| M2-DEV-020 | duplicate | 由 007 的激活时机和已修复的 008 正文刷新覆盖。 | Task 2 |
| M2-DEV-021 | by-design | SPEC §9.4 只要求 50KiB 和截断提示，未要求结构化 `truncated` UI 字段。 | 不修改 |
| M2-DEV-022 | enhancement | 错误信息可更精确，但不影响校验结果或安全边界。 | 后续文案 |
| M2-DEV-023 | by-design | MCP schema 字段名本来就提交给 LLM，不属于凭据。 | 不修改 |
| M2-DEV-024 | by-design | P1 是 registry membership；P3 由统一 permission checker 在 input 后执行，实际顺序符合边界。 | 不修改 |
| M2-DEV-025 | confirmed | Windows 默认 shell 为 `cmd.exe`，其 code page 与 Bash 工具语义不一致。 | Task 5 |
| M2-DEV-026 | confirmed | 工具名和模型语义是 Bash，但实现使用 `shell:true`。 | Task 5 |
| M2-DEV-027 | enhancement | 1MiB 已是明确有界输出；改小阈值会改变 M1 行为，M2 SPEC 未定义新值。 | 后续容量策略 |
| M2-DEV-028 | duplicate | 与 010 相同。 | Task 4 |
| M2-DEV-029 | confirmed | Windows `taskkill` 未等待完成；全量基线已观察到延迟子进程偶发写 marker。 | Task 4 |
| M2-DEV-030 | by-design | `stdin.end` 支持超过 pipe buffer 的异步写入；没有证据表明 64KiB 会直接导致 EPIPE。 | 不修改 |
| M2-DEV-031 | by-design | SPEC/CHECKLIST 明确 resource/resource-link 只保留元数据，不读取远端 body。 | 不修改 |
| M2-DEV-032 | by-design | 空对象是不可序列化的 opaque identity token；每个 ready client 的对象引用仍唯一。 | 不修改 |
| M2-DEV-033 | enhancement | SDK transport 类型断言是已隔离的兼容层技术债，不是当前运行期故障。 | SDK 升级时处理 |
| M2-DEV-034 | already-fixed | `5871e11` 已覆盖嵌套 JSON-like 敏感键；仍保留 manager 边界二次脱敏。 | Task 6 回归 |
| M2-DEV-035 | enhancement | 未知 future block 不在当前 SDK union；forward-compat notice 需新协议策略。 | 后续协议升级 |
| M2-DEV-036 | by-design | shared server record 同时持有 client/pid/refcount；最后一个引用负责关闭，现有复用测试覆盖。 | 不修改 |
| M2-DEV-037 | enhancement | 非 HTTP 数字 code 的分类可更精确，但消息已经去 body/凭据。 | 后续错误类型 |
| M2-DEV-038 | confirmed | manager 应在公开 status 边界再次脱敏，不依赖唯一调用方。 | Task 6 |
| M2-DEV-039 | confirmed | 已确认连续 120 秒无原始 event 超时；任一 event 续期，不限制总时长。 | Task 19 已修复 |
| M2-DEV-040 | confirmed | 无 text/tool/opaque block 的 assistant 被标记 completed。 | Task 7 |
| M2-DEV-041 | duplicate | 与 027 的容量建议相同。 | 后续容量策略 |
| M2-DEV-042 | by-design | Turn lease 固定 generation，单 Turn 中工具名不会因 reload 改变。 | 不修改 |
| M2-DEV-043 | already-fixed | 结构化敏感键递归脱敏，字符串内 Authorization 也由 `redactString` 覆盖。 | 回归验证 |
| M2-DEV-044 | confirmed | 非正整数 `maxSteps` 没有输入防护。 | Task 7 |
| M2-DEV-045 | confirmed | runtime 没有订阅接口；watcher reload 不会触发 React projection 更新。 | Task 2/3 |
| M2-DEV-046 | duplicate | 由 018 的统一 display-safe summary 覆盖。 | Task 6 |
| M2-DEV-047 | confirmed | 当前 e2e 只检查 close flag/HTTP handle，未覆盖延迟子进程；基线 flake 证明测试缺口真实。 | Task 4 |
| M2-DEV-048 | by-design | ToolRegistry 与 Bash 分别拥有边界 timeout，值相同不是错误。 | 不修改 |
| M2-DEV-049 | by-design | MCP schema 必须是 JSON Schema；含函数/Symbol 应在 candidate build 阶段失败。 | 不修改 |
| M2-DEV-050 | by-design | SPEC §5.4 明确 P3 只审计本地 Bash，不按 MCP source 自动授权。 | 不修改 |
| M2-DEV-051 | duplicate | 由 client redaction 与 038/052 的 status 防御覆盖。 | Task 6 |
| M2-DEV-052 | confirmed | 与 038 相同的公开状态边界问题。 | Task 6 |
| M2-DEV-053 | by-design | `structuredClone` 支持循环引用；函数不是合法 MCP JSON payload。 | 不修改 |
| M2-DEV-054 | already-fixed | 当前正则允许 `key`、分隔符周围空白，并不会暴露示例 secret。 | 回归验证 |
| M2-DEV-055 | already-fixed | URL 中的 `token=...` 会命中通用敏感键值规则。 | 回归验证 |
| M2-DEV-056 | already-fixed | `McpClient` 已统一通过 `redactedMcpError` 去 cause、body 和凭据。 | 回归验证 |
| M2-DEV-057 | already-fixed | 最近三次 EVAL 修复已覆盖所列旧结论；跨平台 CI 项仍保持未验收。 | Task 9 复核 |
| M2-DEV-058 | workspace-only | `.contextweft/skills` 是用户本地、被忽略内容，不应由生产修复分支改写。 | 用户配置另行处理 |
| M2-DEV-059 | workspace-only | `transports.ts.backup` 是主工作区未跟踪文件，不能擅自删除或提交。 | 不修改用户文件 |
| M2-DEV-060 | duplicate | 与 013 相同。 | Task 2/3 |
| M2-DEV-061 | by-design | SPEC §6.3 的统一 ID grammar 明确要求 lowercase。 | 不修改 |
| M2-DEV-062 | duplicate | 与 032 相同。 | 不修改 |
| M2-DEV-063 | by-design | validator 错误和调用错误已有不同前缀与阶段，模型可区分。 | 不修改 |
| M2-DEV-064 | enhancement | `performance:local` 属于 M1 基准，当前 M2 budget gate 已在 `performance:extensions`。 | 后续 M1 规格 |
| M2-DEV-065 | by-design | 外部 signal 与 AbortSignal cancel 是不同原因，保留区分有助诊断。 | 不修改 |
| M2-DEV-066 | duplicate | Windows tree-kill 竞态由 029 覆盖，Bash 语义由 025/026 覆盖。 | Task 4/5 |
| M2-DEV-067 | duplicate | 与 033 相同。 | 不修改 |
| M2-DEV-068 | confirmed | `description` 是安全 resource-link 元数据，当前投影丢失。 | Task 6 |
| M2-DEV-069 | enhancement | MCP 和本地进程输出有不同来源/限额；统一多字节截断策略需独立容量规格。 | 后续容量策略 |
| M2-DEV-070 | enhancement | 当前 fixture 与本地基线通过；是否跨平台失败只能由真实 CI 证明。 | CI 验收 |
| M2-DEV-071 | workspace-only | MINIMAX/GLM 变量来自被忽略的本地 settings；README 已说明通用 `${UPPER_SNAKE_CASE}`。 | 用户配置文档 |
| M2-DEV-072 | workspace-only | `MINIMAX_OUTPUT_DIR` 是外部 Server 的业务变量，通用 MCP client 无法推断可写语义。 | Server 自身校验 |
| M2-DEV-073 | workspace-only | 三个 settings 文件位于被忽略的用户本地目录。 | 不修改用户文件 |
| M2-DEV-074 | by-design | 条目自身的复现结果仍满足 `name.length <= 64`；截断加 hash 是预期行为。 | 不修改 |
| M2-DEV-075 | by-design | `structuredClone` 支持循环结构；真实 MCP structuredContent 必须是 JSON。 | 不修改 |
| M2-DEV-076 | by-design | GLM/DeepSeek/MiniMax 模型 ID 可动态增加，客户端不能维护可靠全量白名单。 | 由 Provider 返回错误 |
| M2-DEV-077 | already-fixed | `loadLlmConfig` 已对空 `LLM_API_KEY` fail-fast；authMode 由固定 ProviderProfile 决定。 | 回归验证 |
| M2-DEV-078 | by-design | pre-stream retry 默认值由 `retry.ts` 统一定义，且流开始后禁止重放。 | 不修改 |
| M2-DEV-079 | by-design | SPEC 将 shutdown 定义为 best-effort；日志保留清理失败而不阻止退出。 | 不修改 |
| M2-DEV-080 | enhancement | Ink `unmount` 是幂等清理；当前没有可复现状态破坏。 | 后续清理 |
| M2-DEV-081 | by-design | ToolResult metadata 是内部执行诊断，不属于当前消息渲染协议。 | 不修改 |
| M2-DEV-082 | enhancement | 展示完整 tool input 可能泄露用户/凭据数据，需要独立的脱敏 UX 设计。 | 后续 UX |
| M2-DEV-083 | confirmed | `ExtensionStatus` 支持 notices，但 App 固定传空数组。 | Task 3 |
| M2-DEV-084 | enhancement | 分步进度不是 M2 SPEC 验收项。 | 后续 UX |
| M2-DEV-086 | duplicate | 与 004 相同。 | Task 6 |
| M2-DEV-087 | enhancement | LLM message 已保留错误文本；结构化 provider/retryable 展示需新 TUI 错误模型。 | 后续 UX |
| M2-DEV-088 | confirmed | reducer 使用平行 text/toolCalls，App 固定先渲染全部工具。 | Task 8 |
| M2-DEV-089 | duplicate | 由 088 的确定性组件回归测试覆盖；不复制机器现场 PNG。 | Task 8 |

源报告没有 `M2-DEV-085` 标题；这是编号空缺，不代表遗漏了一个待修行为。

## 3. 修复成功标准

1. 生产入口中的 Slash Command 不进入 LLM；session/Skill 与 runtime 使用同一 controller。
2. pending candidate 不改变 session；只有激活时刷新/停用 Skill 并发布 notice。
3. watcher/manual reload 都更新 TUI generation、notice 和脱敏 `lastReloadError`。
4. Turn cancel、tool timeout、generation drain、SessionEnd timeout 都能终止 Hook/Bash 子进程树。
5. Windows `Bash` 明确使用 Git for Windows，不回退到 cmd、PowerShell 或 WSL。
6. MCP status 显示 transport、脱敏 detail 和 original/local name mapping。
7. 空 assistant response/非法 maxSteps 失败，不伪装为 completed。
8. TUI 文本与 ToolCall 按 stream 到达顺序渲染。
9. 全量类型、lint、测试、覆盖率和性能门禁通过；真实三平台 CI 仍单独验收。
