# M2 Extension Runtime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended)
> or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax
> for tracking.
>
> 本文件是开工时冻结的实施步骤，不作为完成度台账回填；实际完成证据以
> `docs/M2/CHECKLIST.md` 和 `docs/M2/HANDOFF.md` 为准。

**Goal:** 在 TypeScript CLI 中交付 Slash Command、`SKILL.md`、MCP STDIO/Streamable HTTP
和安全 Hook，并保证热重载与 Agent Turn 的 generation 一致性。

**Architecture:** `ExtensionRuntime` 负责不可变 generation、reload 和生命周期；Command、Skill、
MCP、Hook 是独立模块。每个 Agent Turn 获取 `ToolRegistryView + internal extension context` 快照，
所有本地与 MCP 工具继续只通过 ToolRegistry 执行。

**Tech Stack:** Node.js 20+、TypeScript、Ink/React、Zod、AJV 2020、YAML、
`@modelcontextprotocol/sdk` v1.x、Vitest、Biome。

**Authoritative spec:** `docs/M2/SPEC.md`

---

## Phase 1 — 依赖与 ToolRegistry 扩展边界

### Task 1: 登记 M2 依赖与工程命令

**Files:**

- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Modify: `AGENTS.md`
- Modify: `CLAUDE.md`

- [ ] **Step 1: 安装锁定范围内的运行时依赖**

Run:

```bash
pnpm add @modelcontextprotocol/sdk@^1 ajv yaml
```

Expected: `package.json` 新增三个 runtime dependency，`pnpm-lock.yaml` 同步更新且无 peer
dependency 错误。

- [ ] **Step 2: 同步项目技术栈和 M2 当前阶段**

在 `AGENTS.md` 与 `CLAUDE.md` 同步登记：

```markdown
| MCP Client | `@modelcontextprotocol/sdk` v1.x（STDIO + Streamable HTTP） |
| MCP JSON Schema | `ajv`（2020-12） |
| Markdown frontmatter | `yaml` |
```

两份项目指令必须保持相同的依赖版本和技术约束。

- [ ] **Step 3: 验证安装和基线回归**

Run:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

Expected: 安装成功，M1 测试全部通过。

- [ ] **Step 4: 提交依赖变更**

```bash
git add package.json pnpm-lock.yaml AGENTS.md CLAUDE.md
git commit -m "chore(m2-phase1): add extension runtime dependencies"
```

### Task 2: 抽象 Zod/AJV 共用的 ToolInputValidator

**Files:**

- Create: `src/core/tool-registry/validator.ts`
- Modify: `src/core/tool-registry/types.ts`
- Modify: `src/core/tool-registry/index.ts`
- Modify: `src/tools/read-file.ts`
- Modify: `src/tools/write-file.ts`
- Modify: `src/tools/edit-file.ts`
- Modify: `src/tools/bash.ts`
- Modify: `src/tools/glob.ts`
- Modify: `src/tools/grep.ts`
- Test: `tests/tools/tool-registry.test.ts`
- Create: `tests/core/tool-registry/validator.test.ts`

- [ ] **Step 1: 写 validator 失败测试**

```ts
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createAjvValidator, createZodValidator } from '../../../src/core/tool-registry/validator.js';

describe('ToolInputValidator', () => {
  it('exposes the same parse contract for Zod and JSON Schema', () => {
    const zod = createZodValidator(z.object({ value: z.string() }));
    const ajv = createAjvValidator({
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    });

    expect(zod.parse({ value: 'ok' })).toEqual({ success: true, data: { value: 'ok' } });
    expect(ajv.parse({ value: 'ok' })).toEqual({ success: true, data: { value: 'ok' } });
    expect(zod.parse({ value: 1 }).success).toBe(false);
    expect(ajv.parse({ value: 1 }).success).toBe(false);
    expect(ajv.jsonSchema).toMatchObject({ type: 'object' });
  });
});
```

- [ ] **Step 2: 运行测试确认红灯**

Run:

```bash
pnpm test tests/core/tool-registry/validator.test.ts
```

Expected: FAIL，`validator.js` 不存在。

- [ ] **Step 3: 定义统一 validator API**

`src/core/tool-registry/validator.ts` 必须导出：

```ts
export type ToolValidationResult =
  | { readonly success: true; readonly data: unknown }
  | { readonly success: false; readonly message: string };

export interface ToolInputValidator {
  readonly jsonSchema: Readonly<Record<string, unknown>>;
  parse(input: unknown): ToolValidationResult;
}

export function createZodValidator(schema: z.ZodTypeAny): ToolInputValidator;
export function createAjvValidator(
  schema: Readonly<Record<string, unknown>>,
): ToolInputValidator;
```

AJV 使用 2020-12 dialect；错误只拼接 `instancePath + keyword`，不得包含完整输入。

- [ ] **Step 4: 迁移 ToolSpec 并保持工具定义兼容**

`ToolSpec` 改为：

```ts
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly input: ToolInputValidator;
  readonly outputSchema: z.ZodTypeAny;
  readonly source: 'builtin' | 'skill' | `mcp:${string}`;
}
```

把六个内置工具的 `inputSchema` 通过 `createZodValidator()` 包装。`getSchemas()` 直接读取
`spec.input.jsonSchema`，`execute()` 使用 `spec.input.parse()`。

- [ ] **Step 5: 补回归测试并验证唯一执行路径**

在 `tests/tools/tool-registry.test.ts` 增加：

```ts
it('rejects AJV-invalid input before running a dynamic tool', async () => {
  let runs = 0;
  const registry = new ToolRegistry({ checkPermission: () => ({ allowed: true }) });
  registry.register({
    spec: {
      name: 'mcp__demo__echo',
      description: 'Echo',
      source: 'mcp:demo',
      input: createAjvValidator({ type: 'object', required: ['text'], properties: {
        text: { type: 'string' },
      } }),
      outputSchema: toolResultSchema,
    },
    run: async () => {
      runs += 1;
      return { content: 'ok', is_error: false, is_recoverable: false };
    },
  });

  const result = await registry.execute('mcp__demo__echo', { text: 1 }, context());
  expect(result.is_error).toBe(true);
  expect(runs).toBe(0);
});
```

Run:

```bash
pnpm test tests/core/tool-registry tests/tools/tool-registry.test.ts
pnpm typecheck
```

Expected: PASS，M1 工具测试不回退。

- [ ] **Step 6: 提交 validator 边界**

```bash
git add src/core/tool-registry src/tools tests/core/tool-registry tests/tools/tool-registry.test.ts
git commit -m "refactor(m2-phase1): support SDK-independent tool validators"
```

### Task 3: 建立不可变 ToolRegistryView

**Files:**

- Create: `src/core/tool-registry/builder.ts`
- Modify: `src/core/tool-registry/index.ts`
- Modify: `src/core/agent-loop/types.ts`
- Modify: `src/bootstrap.ts`
- Modify: `src/index.ts`
- Modify: `src/tools/index.ts`
- Modify: `src/permissions/index.ts`
- Modify: `src/tui/runner.ts`
- Test: `tests/core/tool-registry/view.test.ts`
- Modify: `tests/permissions/permissions.test.ts`
- Modify: `tests/core/agent-loop/loop.test.ts`
- Modify: `tests/e2e/demo.test.ts`
- Modify: `tests/performance/measure.ts`
- Modify: `tests/tools/index.test.ts`
- Modify: `tests/tools/tool-registry.test.ts`
- Modify: `tests/tui/conversation.test.ts`

- [ ] **Step 1: 写 snapshot 与动态 P1 失败测试**

```ts
it('keeps an old view immutable when a new view adds a tool', async () => {
  const builder = new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) });
  builder.add(tool('One'));
  const first = builder.build();
  builder.add(tool('Two'));
  const second = builder.build();

  expect(first.getSchemas().map((entry) => entry.name)).toEqual(['One']);
  expect(second.getSchemas().map((entry) => entry.name)).toEqual(['One', 'Two']);
  expect((await first.execute('Two', {}, context())).content).toMatch(/not registered/i);
});
```

- [ ] **Step 2: 运行测试确认红灯**

```bash
pnpm test tests/core/tool-registry/view.test.ts
```

Expected: FAIL，`ToolRegistryBuilder` 不存在。

- [ ] **Step 3: 实现 builder/view 分离**

导出只读接口：

```ts
export interface ToolRegistryView {
  getSchemas(): readonly LlmToolDefinition[];
  execute(name: string, input: unknown, context: ToolContext): Promise<ToolResult>;
}

export class ToolRegistryBuilder {
  add(tool: Tool): void;
  build(): ToolRegistryView;
}
```

`build()` 必须复制 Map。P1 直接以 snapshot Map 是否存在作为准入，`createPermissionChecker()`
不再捕获启动期工具名；P3 仍只处理 `Bash`。

同一 Task 内把 `AgentTurnConfig.toolRegistry` 改为 `ToolRegistryView`；`createM1Runtime()` 使用 builder
注册六个内置工具后返回 view；`registerBuiltinTools()` 接受 builder。删除生产代码中的可变
`ToolRegistry` 执行对象，避免在后续 Phase 保留第二条工具路径。更新 M1 loop、
TUI、tool registry、performance 与 e2e fixture 使用 builder/view。

- [ ] **Step 4: 验证重复名称和 source 诊断**

增加测试：重复 tool name 抛出同时包含旧、新 `source` 的错误；错误不得包含 tool input。

Run:

```bash
pnpm test tests/core/tool-registry/view.test.ts tests/permissions/permissions.test.ts
pnpm test tests/core/agent-loop tests/tools tests/tui/conversation.test.ts tests/e2e/demo.test.ts
pnpm test tests/performance/measure.test.ts
pnpm typecheck
```

Expected: PASS。

- [ ] **Step 5: 提交 immutable view**

```bash
git add src/core/tool-registry src/core/agent-loop src/bootstrap.ts src/index.ts src/tools/index.ts \
  src/permissions src/tui/runner.ts tests/core tests/e2e/demo.test.ts tests/performance \
  tests/permissions tests/tools tests/tui/conversation.test.ts
git commit -m "refactor(m2-phase1): add immutable tool registry views"
```

---

## Phase 2 — Extension 配置

### Task 4: 配置 schema、两级合并与 env 模板

**Files:**

- Create: `src/extensions/errors.ts`
- Create: `src/extensions/config/types.ts`
- Create: `src/extensions/config/schema.ts`
- Create: `src/extensions/config/env-template.ts`
- Create: `src/extensions/config/loader.ts`
- Test: `tests/extensions/config/loader.test.ts`
- Test: `tests/extensions/config/env-template.test.ts`

- [ ] **Step 1: 写两级覆盖和敏感模板测试**

```ts
it('replaces project entries by id instead of deep-merging security fields', async () => {
  const user = parseExtensionConfig({
    schemaVersion: 1,
    mcpServers: { demo: {
      enabled: true,
      transport: 'stdio',
      command: 'node',
      denyTools: ['delete'],
    } },
  }, 'user');
  const project = parseExtensionConfig({
    schemaVersion: 1,
    mcpServers: { demo: {
      enabled: true,
      transport: 'streamable-http',
      url: 'https://example.test/mcp',
    } },
  }, 'project');
  const loaded = mergeExtensionConfigs(user, project);
  expect(loaded.mcpServers.demo).toMatchObject({ transport: 'streamable-http' });
  expect(loaded.mcpServers.demo).not.toHaveProperty('denyTools');
});

it('requires environment templates for authorization headers', () => {
  expect(() => resolveHeaderTemplates(
    { Authorization: 'Bearer plaintext-secret' },
    {},
  )).toThrow(/environment variable/i);
});
```

- [ ] **Step 2: 运行测试确认红灯**

```bash
pnpm test tests/extensions/config
```

Expected: FAIL，配置模块不存在。

- [ ] **Step 3: 实现 discriminated config schema**

`schema.ts` 使用 Zod 定义 `schemaVersion: 1`、stdio/http Server、四类 Hook map 和
`allowCommandOverrides`。ID 统一匹配 `^[a-z0-9][a-z0-9_-]{0,63}$`。

导出：

```ts
export function parseExtensionConfig(value: unknown, source: string): ExtensionConfig;
export function mergeExtensionConfigs(
  user: ExtensionConfig,
  project: ExtensionConfig,
): ExtensionConfig;
```

- [ ] **Step 4: 实现严格 env 展开**

`expandEnvTemplate(value, env)` 仅接受 `${UPPER_SNAKE_CASE}`，缺失/空值失败，不支持默认值、
命令替换或嵌套。另导出 `resolveHeaderTemplates(headers, env)` 和
`resolveProcessEnvTemplates(values, env)`，执行 `SPEC.md §6.4` 的敏感字段规则；URL credentials 失败。

- [ ] **Step 5: 实现文件加载但不创建用户文件**

```ts
export interface ExtensionConfigPaths {
  readonly userSettings: string;
  readonly projectSettings: string;
  readonly userCommands: string;
  readonly projectCommands: string;
  readonly userSkills: string;
  readonly projectSkills: string;
}

export async function loadExtensionConfig(
  input: ExtensionConfigLoadInput,
): Promise<ResolvedExtensionConfig>;
```

不存在的 settings 返回空配置；存在但 JSON 非法必须失败。Loader 不创建 `.contextweft`。

- [ ] **Step 6: 补安全矩阵并验证**

用 `it.each` 覆盖 Authorization、Proxy-Authorization、X-API-Key、token/secret/password header、
HTTP 非回环、HTTP 回环、缺失 env、空 env 和 URL credentials。

Run:

```bash
pnpm test tests/extensions/config
pnpm typecheck
pnpm lint
```

Expected: PASS，输出中不含 fixture secret。

- [ ] **Step 7: 提交配置层**

```bash
git add src/extensions/errors.ts src/extensions/config tests/extensions/config
git commit -m "feat(m2-phase2): load and secure extension configuration"
```

---

## Phase 3 — Slash Command

### Task 5: Command tokenizer、模板和 Markdown loader

**Files:**

- Create: `src/extensions/commands/types.ts`
- Create: `src/extensions/commands/parser.ts`
- Create: `src/extensions/commands/template.ts`
- Create: `src/extensions/commands/markdown-loader.ts`
- Create: `src/extensions/commands/registry.ts`
- Test: `tests/extensions/commands/parser.test.ts`
- Test: `tests/extensions/commands/loader.test.ts`

- [ ] **Step 1: 写 parser/table 测试**

```ts
it.each([
  ['/review src/a.ts --focus security', ['src/a.ts'], { focus: 'security' }],
  ['/review "src/a b.ts" --focus=types', ['src/a b.ts'], { focus: 'types' }],
  ['/review -- --literal', ['--literal'], {}],
])('parses %s', (input, positionals, named) => {
  expect(parseCommandInput(input)).toMatchObject({ name: 'review', positionals, named });
});

it('rejects an unterminated quote without submitting partial input', () => {
  expect(() => parseCommandInput('/review "src/a.ts')).toThrow(CommandParseError);
});
```

- [ ] **Step 2: 运行测试确认红灯**

```bash
pnpm test tests/extensions/commands/parser.test.ts
```

Expected: FAIL。

- [ ] **Step 3: 实现 parser 与 effect 类型**

```ts
export type CommandEffect =
  | { readonly type: 'display'; readonly text: string }
  | { readonly type: 'submit'; readonly message: string }
  | { readonly type: 'activate-skill'; readonly name: string; readonly task?: string }
  | { readonly type: 'reload' }
  | { readonly type: 'clear' };
```

Parser 只在第一个非空字符为 `/` 时命中；命令名转小写前先校验合法字符。解析错误包含命令名和
usage，不包含其他用户输入全文。

- [ ] **Step 4: 实现 Markdown frontmatter 和模板展开**

Loader 使用 `yaml`，正文最大 64KiB。模板支持 `{{1}}`、`{{name}}`、`{{args}}`；缺失变量抛
`CommandParseError`。不使用 `eval`、shell 或动态 import。

- [ ] **Step 5: 实现两级 registry 覆盖**

```ts
export interface CommandRegistryView {
  list(): readonly CommandDefinition[];
  get(name: string): CommandDefinition | undefined;
}
```

项目级覆盖用户级。内置命令只有被项目级 `allowCommandOverrides` 列出时才允许覆盖。

- [ ] **Step 6: 验证 loader 和模板**

Run:

```bash
pnpm test tests/extensions/commands
pnpm typecheck
```

Expected: PASS；测试覆盖非法 YAML、name/文件名冲突、正文超限、重复 name、缺失模板变量和
内置覆盖拒绝。

- [ ] **Step 7: 提交 Command core**

```bash
git add src/extensions/commands tests/extensions/commands
git commit -m "feat(m2-phase3): load and expand slash commands"
```

### Task 6: 内置命令与 CommandRouter

**Files:**

- Create: `src/extensions/commands/router.ts`
- Create: `src/extensions/commands/builtins/help.ts`
- Create: `src/extensions/commands/builtins/mcp.ts`
- Create: `src/extensions/commands/builtins/skill.ts`
- Create: `src/extensions/commands/builtins/hooks.ts`
- Create: `src/extensions/commands/builtins/clear.ts`
- Test: `tests/extensions/commands/router.test.ts`

- [ ] **Step 1: 写结构化 effect 测试**

```ts
it('routes built-ins without entering the Agent Loop', async () => {
  expect(await router.route('/mcp reload')).toEqual({ type: 'reload' });
  expect(await router.route('/skill use review src')).toEqual({
    type: 'activate-skill',
    name: 'review',
    task: 'src',
  });
  expect(await router.route('normal question')).toBeNull();
});
```

- [ ] **Step 2: 运行红灯并实现 router**

```bash
pnpm test tests/extensions/commands/router.test.ts
```

实现 `route(input): Promise<CommandEffect | null>`，内置命令优先使用最终 registry 定义；Markdown
Command 返回 `submit`，不直接调用 conversation 或 React。

- [ ] **Step 3: 覆盖 running/idle policy**

Router 接收只读 `CommandRuntimeState`。运行中允许 help/list/status；clear 返回 display error；reload
返回 queued reload effect；自定义 submit 交给唯一 pending message 槽。

- [ ] **Step 4: 验证并提交**

```bash
pnpm test tests/extensions/commands
pnpm typecheck
git add src/extensions/commands tests/extensions/commands
git commit -m "feat(m2-phase3): route built-in extension commands"
```

---

## Phase 4 — Skill

### Task 7: Skill 发现、覆盖和会话激活状态

**Files:**

- Create: `src/extensions/skills/types.ts`
- Create: `src/extensions/skills/loader.ts`
- Create: `src/extensions/skills/registry.ts`
- Create: `src/extensions/skills/session-state.ts`
- Test: `tests/extensions/skills/loader.test.ts`
- Test: `tests/extensions/skills/session-state.test.ts`

- [ ] **Step 1: 写 loader 与激活限制测试**

```ts
it('loads metadata without exposing every body as active context', async () => {
  const registry = await loadSkills(paths);
  const listed = registry.list();
  expect(listed).toEqual([
    expect.objectContaining({ name: 'review', description: 'Review code' }),
  ]);
  expect(JSON.stringify(listed)).not.toContain('Review workflow body');
});

it('keeps activation immutable on an over-limit request', () => {
  const skills = Array.from({ length: 9 }, (_, index) => ({
    name: `skill-${index}`,
    description: `Skill ${index}`,
    root: `/fixture/skill-${index}`,
    body: `Body ${index}`,
  }));
  const before = skills.slice(0, 8).reduce(activateSkill, createSessionExtensionState());
  expect(() => activateSkill(before, skills[8]!)).toThrow(/8/);
  expect(before.activeSkillNames).toHaveLength(8);
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/extensions/skills
```

Expected: FAIL。

- [ ] **Step 3: 实现严格 SKILL.md loader**

要求：目录名等于 frontmatter name；description ≤ 500 字符；正文 ≤ 64KiB；项目级覆盖用户级；
同层重复失败；最多激活 8 个、总正文 ≤ 256KiB。

- [ ] **Step 4: 实现不可变 SessionExtensionState**

```ts
export interface SessionExtensionState {
  readonly activeSkillNames: readonly string[];
  readonly sessionContext: readonly string[];
}

export function activateSkill(
  state: SessionExtensionState,
  skill: LoadedSkill,
): SessionExtensionState;
export function disableSkill(
  state: SessionExtensionState,
  name: string,
): SessionExtensionState;
```

重复激活幂等。reload 删除 Skill 时返回新 state 和停用 notice，不修改旧 state。

- [ ] **Step 5: 验证并提交**

```bash
pnpm test tests/extensions/skills
pnpm typecheck
git add src/extensions/skills tests/extensions/skills
git commit -m "feat(m2-phase4): discover and activate skills"
```

### Task 8: UseSkill、ReadSkillResource 与 Turn context

**Files:**

- Create: `src/extensions/skills/use-skill-tool.ts`
- Create: `src/extensions/skills/read-resource-tool.ts`
- Create: `src/core/prompt/composer.ts`
- Modify: `src/core/agent-loop/types.ts`
- Modify: `src/core/agent-loop/loop.ts`
- Test: `tests/extensions/skills/tools.test.ts`
- Modify: `tests/core/agent-loop/prompt.test.ts`

- [ ] **Step 1: 写当前 Turn/后续 Turn 行为测试**

```ts
it('returns a skill body now and injects it only into later turn context', async () => {
  const reviewSkill = {
    name: 'review',
    description: 'Review code',
    root: '/fixture/review',
    body: 'Review workflow',
  };
  const registry = createSkillRegistry([reviewSkill]);
  const session = createSessionExtensionController();
  const useSkillTool = createUseSkillTool({ registry, session });
  const before = composeTurnContext(registry, session.snapshot());
  const result = await useSkillTool.run({ name: 'review' }, context());
  const after = composeTurnContext(registry, session.snapshot());
  expect(result.content).toContain('Review workflow');
  expect(JSON.stringify(before)).not.toContain('Review workflow');
  expect(JSON.stringify(after)).toContain('Review workflow');
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/extensions/skills/tools.test.ts tests/core/agent-loop/prompt.test.ts
```

- [ ] **Step 3: 实现两个 Skill tools**

`UseSkill` 输入 `{ name }`；`ReadSkillResource` 输入 `{ skill, path }`。二者使用 Zod validator，
`source: 'skill'`。导出 `createUseSkillTool({ registry, session })` 和
`createReadSkillResourceTool({ registry, session })`，通过工厂闭包注入 `SessionExtensionController`，
不扩展通用 ToolContext，也不使用模块级全局变量。

资源读取必须：拒绝绝对路径、realpath/symlink 逃逸、NUL/非法 UTF-8；限制在 `resources/`；50KiB
有界截断；未激活 Skill 拒绝。

- [ ] **Step 4: 扩展 AgentTurnConfig 的 internal context**

```ts
export interface AgentTurnConfig {
  // existing fields remain
  readonly extensionContext?: readonly Message[];
}
```

`initialHistory()` 按以下顺序构建：历史 → runtime context → extension context → 当前 user message。
system prompt 保持稳定，不包含 Skill。

- [ ] **Step 5: 验证 opaque/internal 投影不回退**

```bash
pnpm test tests/extensions/skills tests/core/agent-loop tests/tui
pnpm typecheck
```

Expected: Skill context 发给 LLM，但 `MessageView` 不显示 internal message。

- [ ] **Step 6: 提交 Skill tools**

```bash
git add src/extensions/skills src/core/prompt src/core/agent-loop tests/extensions/skills tests/core/agent-loop
git commit -m "feat(m2-phase4): expose skills through tools and turn context"
```

---

## Phase 5 — Hook

### Task 9: Hook 子进程协议与安全执行器

**Files:**

- Create: `src/extensions/hooks/types.ts`
- Create: `src/extensions/hooks/loader.ts`
- Create: `src/extensions/hooks/runner.ts`
- Create: `src/extensions/hooks/environment.ts`
- Test: `tests/extensions/hooks/runner.test.ts`
- Fixture: `tests/fixtures/hooks/hook-runner.mjs`

- [ ] **Step 1: 写退出协议矩阵**

```ts
it.each([
  ['allow', 0, 'allowed'],
  ['block', 2, 'blocked'],
  ['invalid-json', 0, 'error'],
  ['exit-1', 1, 'error'],
])('normalizes %s', async (mode, _exit, expected) => {
  const result = await runner.run('PreToolUse', hook(mode), event, signal());
  expect(result.status).toBe(expected);
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/extensions/hooks/runner.test.ts
```

- [ ] **Step 3: 实现有界 Hook runner**

Hook 通过平台 shell 启动；stdin 写一个脱敏 JSON；stdout/stderr 各限制 64KiB；默认 5 秒；Abort
终止 shell 与直接子进程。只继承 SPEC §11.5 的最小环境并剥离敏感变量。

```ts
export type HookRunResult =
  | { readonly status: 'allowed'; readonly context?: string }
  | { readonly status: 'blocked'; readonly reason: string }
  | { readonly status: 'error'; readonly error: HookExecutionError };
```

- [ ] **Step 4: 实现 Hook 顺序与 fail policy**

同一事件按 `order`、ID 排序。PreToolUse block/error 立即停止；其他事件的 error 写脱敏 warning 并
继续。Runner 不允许返回修改后 input。

- [ ] **Step 5: 验证超时、取消和环境**

```bash
pnpm test tests/extensions/hooks/runner.test.ts
pnpm typecheck
```

Expected: timeout/Abort 后 fixture 子进程退出；fixture 读取不到 LLM/MCP/token/secret 变量。

- [ ] **Step 6: 提交 Hook runner**

```bash
git add src/extensions/hooks tests/extensions/hooks tests/fixtures/hooks
git commit -m "feat(m2-phase5): execute bounded lifecycle hooks"
```

### Task 10: 把 Pre/Post Hook 接入唯一 ToolRegistry 路径

**Files:**

- Modify: `src/core/tool-registry/builder.ts`
- Modify: `src/core/tool-registry/index.ts`
- Modify: `src/core/tool-registry/types.ts`
- Test: `tests/core/tool-registry/hooks.test.ts`

- [ ] **Step 1: 写工具执行顺序测试**

```ts
it('runs permission, validation, pre, tool, post, output in order', async () => {
  const order: string[] = [];
  const view = buildView({
    permission: () => { order.push('permission'); return { allowed: true }; },
    validator: validatorRecording(order),
    hooks: hooksRecording(order),
    tool: toolRecording(order),
    outputValidator: outputValidatorRecording(order),
  });
  await view.execute('Demo', { value: 'ok' }, context());
  expect(order).toEqual(['permission', 'input', 'pre', 'tool', 'post', 'output']);
});

it('never runs a tool when PreToolUse errors', async () => {
  const run = vi.fn();
  const result = await viewWithFailingPreHook(run).execute('Demo', {}, context());
  expect(run).not.toHaveBeenCalled();
  expect(result.content).toMatch(/hook/i);
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/core/tool-registry/hooks.test.ts
```

- [ ] **Step 3: 注入 HookRunnerView**

Builder 接受 generation 对应的 HookRunnerView。`execute()` 严格执行 SPEC §11.2 顺序；Pre/Post
context 追加到 ToolResult 后再做最终 output schema 校验。P1/P3 拒绝时不触发 Hook。

- [ ] **Step 4: 验证并提交**

```bash
pnpm test tests/core/tool-registry tests/tools tests/permissions
pnpm typecheck
git add src/core/tool-registry tests/core/tool-registry
git commit -m "feat(m2-phase5): enforce hooks in the tool execution pipeline"
```

---

## Phase 6 — MCP

### Task 11: MCP 工具命名、schema 和结果归一化

**Files:**

- Create: `src/extensions/mcp/types.ts`
- Create: `src/extensions/mcp/tool-name.ts`
- Create: `src/extensions/mcp/tool-adapter.ts`
- Create: `src/extensions/mcp/result-normalizer.ts`
- Test: `tests/extensions/mcp/tool-adapter.test.ts`
- Test: `tests/extensions/mcp/result-normalizer.test.ts`

- [ ] **Step 1: 写命名与结果矩阵**

```ts
it('namespaces tools and uses a stable suffix for invalid long names', () => {
  expect(toLocalToolName('github', 'search')).toBe('mcp__github__search');
  expect(toLocalToolName('github', 'name with spaces'.repeat(8)))
    .toMatch(/^mcp__github__[a-z0-9_-]+__[a-f0-9]{8}$/);
});

it('drops binary payloads but preserves bounded metadata', () => {
  const result = normalizeMcpResult({
    content: [{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(1000) }],
  });
  expect(result.content).toContain('image/png');
  expect(result.content).not.toContain('AAAA');
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/extensions/mcp/tool-adapter.test.ts tests/extensions/mcp/result-normalizer.test.ts
```

- [ ] **Step 3: 实现稳定映射和冲突检测**

合法名称直接使用 `mcp__server__tool`；非法或过长名称使用合法前缀 + SHA-256 前 8 hex。
同 Server 映射冲突导致 generation 构建失败。映射对象不含 tool schema/input。

- [ ] **Step 4: 实现 AJV tool proxy**

```ts
export function createMcpTool(
  serverId: string,
  definition: McpToolDefinition,
  caller: McpToolCaller,
): Tool;
```

使用 `createAjvValidator()` 编译 inputSchema；`source` 为 `mcp:<serverId>`；run 传播 AbortSignal。

- [ ] **Step 5: 实现有界结果**

text + stable `structuredContent` 保留；binary 仅保留类型/MIME/大小；resource 仅保留 URI/name/MIME；
总输出 50KiB 头尾截断；MCP isError 与异常按 SPEC §10.6 映射。

- [ ] **Step 6: 验证并提交**

```bash
pnpm test tests/extensions/mcp/tool-adapter.test.ts tests/extensions/mcp/result-normalizer.test.ts
pnpm typecheck
git add src/extensions/mcp tests/extensions/mcp
git commit -m "feat(m2-phase6): adapt MCP tools to the local registry"
```

### Task 12: MCP STDIO Client 与 Manager

**Files:**

- Create: `src/extensions/mcp/client.ts`
- Create: `src/extensions/mcp/transports.ts`
- Create: `src/extensions/mcp/manager.ts`
- Create: `tests/fixtures/mcp/stdio-server.ts`
- Test: `tests/extensions/mcp/stdio.test.ts`
- Test: `tests/extensions/mcp/manager.test.ts`

- [ ] **Step 1: 写真实 STDIO fixture 集成测试**

```ts
it('discovers and calls a stdio tool through the ToolRegistry view', async () => {
  const manager = await createMcpManager(stdioFixtureConfig(), dependencies());
  const view = buildToolView(manager.tools());
  const result = await view.execute(
    'mcp__stdio-fixture__echo',
    { text: 'hello' },
    context(),
  );
  expect(result).toMatchObject({ is_error: false });
  expect(result.content).toContain('hello');
  await manager.close();
  expect(await fixtureProcessExists()).toBe(false);
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/extensions/mcp/stdio.test.ts
```

- [ ] **Step 3: 实现 transport factory**

`StdioClientTransport` 使用 `process.execPath` fixture；生产配置支持 command/args/cwd/env。env 以清理后的
父环境为基线，只加入显式配置项。stderr 有界转发到项目 logger，不直接 inherit。

- [ ] **Step 4: 实现 Manager 状态和 tool filtering**

```ts
export interface McpManagerView {
  readonly statuses: readonly McpServerStatus[];
  tools(): readonly Tool[];
  close(reason?: unknown): Promise<void>;
}
```

连接后 `listTools()`；allowTools 精确白名单、denyTools 最终优先；引用不存在工具失败；单个首次连接
失败进入 error 状态但不抛掉其他 Server。

- [ ] **Step 5: 验证失败隔离、Abort 和清理**

```bash
pnpm test tests/extensions/mcp/stdio.test.ts tests/extensions/mcp/manager.test.ts
pnpm typecheck
```

Expected: 一个 Server 退出不影响另一个；close/Abort 后无残留进程。

- [ ] **Step 6: 提交 STDIO MCP**

```bash
git add src/extensions/mcp tests/extensions/mcp tests/fixtures/mcp
git commit -m "feat(m2-phase6): connect MCP servers over stdio"
```

### Task 13: Streamable HTTP、静态 Header 模板和取消

**Files:**

- Modify: `src/extensions/mcp/transports.ts`
- Modify: `src/extensions/mcp/client.ts`
- Modify: `src/extensions/mcp/manager.ts`
- Create: `tests/fixtures/mcp/http-server.ts`
- Test: `tests/extensions/mcp/http.test.ts`

- [ ] **Step 1: 写回环 HTTP 与 Header 保密测试**

```ts
it('calls a Streamable HTTP tool without exposing authorization', async () => {
  const secret = 'mcp-fixture-secret';
  const server = await startHttpFixture({ expectedAuthorization: `Bearer ${secret}` });
  const logs: string[] = [];
  const manager = await createMcpManager(httpConfig(server.url), dependencies({
    env: { MCP_TOKEN: secret },
    log: (line) => logs.push(line),
  }));
  const view = buildToolView(manager.tools());
  const result = await view.execute(
    'mcp__http-fixture__echo',
    { text: 'ok' },
    context(),
  );
  expect(result.is_error).toBe(false);
  expect(JSON.stringify({ logs, result })).not.toContain(secret);
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/extensions/mcp/http.test.ts
```

- [ ] **Step 3: 实现 StreamableHTTPClientTransport**

只接受已通过 HTTPS/loopback 校验的 URL。把已展开 Header 放在 transport request init，不放入
status/error。fixture 使用 `node:http` 和 SDK transport，不新增 Web server 依赖。连接和 listTools
默认 10 秒；tool call 使用 ToolRegistry AbortSignal。

- [ ] **Step 4: 验证协议错误、连接失败和取消**

测试 401、500、无效 MCP 响应、连接超时、call abort、Server close。所有错误必须脱敏且不包含
完整响应体。

Run:

```bash
pnpm test tests/extensions/mcp
pnpm typecheck
```

- [ ] **Step 5: 提交 HTTP MCP**

```bash
git add src/extensions/mcp tests/extensions/mcp tests/fixtures/mcp
git commit -m "feat(m2-phase6): connect MCP servers over streamable HTTP"
```

---

## Phase 7 — Generation、reload 与应用集成

### Task 14: RuntimeGeneration、Turn lease 与原子 reload

**Files:**

- Create: `src/extensions/types.ts`
- Create: `src/extensions/runtime.ts`
- Create: `src/extensions/config/watcher.ts`
- Test: `tests/extensions/runtime.test.ts`
- Test: `tests/extensions/watcher.test.ts`

- [ ] **Step 1: 写 Turn 一致性和 rollback 测试**

```ts
it('activates a prepared generation only after the active turn releases', async () => {
  const source = createMutableGenerationSource(generationWithTool('old'));
  const runtime = await createFixtureRuntime(source);
  const lease = runtime.beginTurn();
  source.set(generationWithTool('new'));
  await runtime.reload('manual');
  expect(runtime.currentGeneration.id).toBe(1);
  expect(lease.tools.getSchemas().map((tool) => tool.name)).toContain('old');
  await lease.release();
  expect(runtime.currentGeneration.id).toBe(2);
});

it('retains the current generation when candidate validation fails', async () => {
  const source = createMutableGenerationSource(validGeneration());
  const runtime = await createFixtureRuntime(source);
  source.setInvalid('duplicate tool name');
  await expect(runtime.reload('manual')).rejects.toThrow(ReloadError);
  expect(runtime.currentGeneration.id).toBe(1);
});

it('reuses only MCP clients whose resolved connection fingerprint is unchanged', async () => {
  const fixture = await createReloadFixture();
  const first = fixture.runtime.currentGeneration;
  fixture.changeCommandsOnly();
  await fixture.runtime.reload('manual');
  expect(fixture.runtime.currentGeneration.mcpClientIds).toEqual(first.mcpClientIds);
  fixture.changeResolvedHeader('demo');
  await fixture.runtime.reload('manual');
  expect(fixture.runtime.currentGeneration.mcpClientIds.demo)
    .not.toBe(first.mcpClientIds.demo);
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/extensions/runtime.test.ts
```

- [ ] **Step 3: 实现 generation/lease 生命周期**

```ts
export interface TurnLease {
  readonly generationId: number;
  readonly commands: CommandRegistryView;
  readonly tools: ToolRegistryView;
  readonly extensionContext: readonly Message[];
  release(): Promise<void>;
}

export interface ExtensionRuntime {
  beginTurn(): TurnLease;
  reload(reason: 'manual' | 'watch'): Promise<ReloadResult>;
  close(): Promise<void>;
}
```

旧 generation lease 归零后关闭；最大 drain 30 秒；同一时间只保留最新候选 generation；候选失败
关闭其独占 MCP Client 并保留旧 generation。MCP Client 以 Server 配置和已解析 Header/env 的
脱敏指纹判定是否可复用；复用连接必须有明确引用计数/所有权，只在最后一个 generation
释放时 close 一次。凭据变化必须建立新 Client，指纹和错误不得含凭据明文。

- [ ] **Step 4: 实现 watcher**

监听 settings/commands/skills 两级路径，300ms debounce；处理 rename、删除和重建；重复事件合并；
watcher error 记录并保留当前 generation。自动和手动调用同一 `reload()`。

- [ ] **Step 5: 验证 watcher 实际文件事件**

```bash
pnpm test tests/extensions/runtime.test.ts tests/extensions/watcher.test.ts
pnpm typecheck
```

Expected: Windows 允许多余事件但只激活一个 generation；临时目录清理后无 watcher handle。

- [ ] **Step 6: 提交 ExtensionRuntime**

```bash
git add src/extensions/types.ts src/extensions/runtime.ts src/extensions/config/watcher.ts tests/extensions
git commit -m "feat(m2-phase7): add atomic extension generations and reload"
```

### Task 15: TUI Command effect 与 pending/reload 顺序

**Files:**

- Modify: `src/tui/app.tsx`
- Modify: `src/tui/hooks/useConversation.ts`
- Modify: `src/tui/conversation-state.ts`
- Modify: `src/tui/runner.ts`
- Create: `src/tui/hooks/useExtensions.ts`
- Create: `src/tui/components/ExtensionStatus.tsx`
- Test: `tests/tui/commands.test.tsx`
- Modify: `tests/tui/conversation.test.ts`

- [ ] **Step 1: 写 effect 与顺序测试**

```ts
it('activates queued reload before consuming the pending message', async () => {
  const events = await runConversationScenario({
    activeTurn: 'first',
    pendingMessage: 'second',
    pendingReload: generation(2),
  });
  expect(events).toEqual(['finish:first', 'activate:g2', 'start:second:g2']);
});

it('shows status commands while a turn is running without replacing pending input', async () => {
  const ui = renderAppFixture({ status: 'running', pendingMessage: 'keep-me' });
  await ui.submit('/mcp status');
  expect(ui.lastFrame()).toContain('MCP');
  expect(ui.state().pendingMessage).toBe('keep-me');
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/tui/commands.test.tsx tests/tui/conversation.test.ts
```

- [ ] **Step 3: 在提交前接入 CommandRouter**

App 把输入交给 `useExtensions.submit()`；null effect 才进入普通 conversation。display 不提交；submit
沿用 pending；activate-skill 原子更新会话状态，有 task 时再提交 task，无 task 时只显示激活结果；
clear 仅 idle；reload 可 running queued。

- [ ] **Step 4: Runner 获取并释放 TurnLease**

`createRunner()` 每次 run 调 `beginTurn()`，把 lease tools/context 传给 Agent Loop，并在 finally release。
release 和 pending reload 激活完成后，conversation 才启动 pending message。

- [ ] **Step 5: 渲染安全状态投影**

`ExtensionStatus` 只显示 generation、Server ID/state/tool count、active Skill names 和脱敏 notice。
禁止把 Header、env、Skill body、Hook stdin 放进 props。

- [ ] **Step 6: 验证并提交**

```bash
pnpm test tests/tui tests/extensions/commands tests/extensions/skills
pnpm typecheck
git add src/tui tests/tui
git commit -m "feat(m2-phase7): route extension commands through the TUI"
```

### Task 16: 异步 bootstrap、Session hooks 与关闭

**Files:**

- Modify: `src/bootstrap.ts`
- Modify: `src/index.ts`
- Modify: `src/tui/index.tsx`
- Modify: `src/tui/app.tsx`
- Test: `tests/bootstrap.test.ts`
- Test: `tests/extensions/session-lifecycle.test.ts`

- [ ] **Step 1: 写启动/关闭生命周期测试**

```ts
it('runs SessionStart once and SessionEnd from the active exit generation', async () => {
  const events: string[] = [];
  const fixture = await createExtensionFixture({ events });
  const runtime = await createRuntime({
    env: fixture.env,
    logger: fixture.logger,
    cwd: fixture.cwd,
    homeDir: fixture.homeDir,
  });
  await runtime.extensions.reload('manual');
  await runtime.close();
  expect(events.filter((event) => event === 'SessionStart')).toHaveLength(1);
  expect(events.at(-1)).toBe('SessionEnd:g2');
});
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/bootstrap.test.ts tests/extensions/session-lifecycle.test.ts
```

- [ ] **Step 3: 把 createM1Runtime 演进为 createRuntime**

返回 `Promise<Runtime>`；先构造 LLM，再构造 ExtensionRuntime；初始本地配置错误 fail-fast，单 MCP
连接失败只形成 error status。保留一个测试兼容 helper 仅在 tests 使用，不保留两个生产 bootstrap。

- [ ] **Step 4: 实现关闭路径**

正常 TUI exit、SIGINT、初始化后异常均调用 `runtime.close()` 一次。close 取消 watcher、候选 reload、
MCP Client 和 Hook；SessionEnd 最多等待 5 秒。禁止 `process.exit()` 跳过 finally。

- [ ] **Step 5: 验证并提交**

```bash
pnpm test tests/bootstrap.test.ts tests/extensions/session-lifecycle.test.ts tests/tui
pnpm typecheck
git add src/bootstrap.ts src/index.ts src/tui tests/bootstrap.test.ts tests/extensions
git commit -m "feat(m2-phase7): assemble and close the extension runtime"
```

---

## Phase 8 — 组合验收、CI 与文档

### Task 17: STDIO/HTTP 组合 e2e

**Files:**

- Create: `tests/fixtures/extensions/project/.contextweft/commands/review.md`
- Create: `tests/fixtures/extensions/project/.contextweft/skills/mcp-review/SKILL.md`
- Create: `tests/fixtures/extensions/project/.contextweft/hooks/audit.mjs`
- Create: `tests/e2e/m2-extension-demo.test.ts`
- Modify: `vitest.config.ts`

- [ ] **Step 1: 写组合 e2e（先失败）**

```ts
it.each(['stdio', 'streamable-http'] as const)(
  'runs slash → skill → %s MCP → hooks → final answer',
  async (transport) => {
    const demo = await startM2Demo({ transport });
    const result = await demo.submit('/skill use mcp-review inspect fixture');
    expect(result.status).toBe('completed');
    expect(result.activeSkills).toEqual(['mcp-review']);
    expect(result.toolNames).toEqual([`mcp__demo__inspect`]);
    expect(result.hookEvents).toEqual(['PreToolUse', 'PostToolUse']);
    expect(result.finalText).toContain('fixture-ok');
    await demo.close();
    expect(await demo.hasOpenHandles()).toBe(false);
  },
);
```

- [ ] **Step 2: 运行红灯**

```bash
pnpm test tests/e2e/m2-extension-demo.test.ts
```

- [ ] **Step 3: 完成 deterministic fixture LLM 与 demo harness**

Fixture LLM 只根据收到的 tool schemas 和 tool results 产生固定事件；不得调用真实 API。HTTP 使用随机
回环端口，STDIO 使用 `process.execPath`；测试目录位于 OS tmp，不写仓库根 `test/`。

- [ ] **Step 4: 增加 reload/cancel/security e2e**

同一文件加入：reload 成功下一 Turn 切换、reload 失败旧工具仍可用、运行中 reload generation 固定、
PreTool block、一个 Server 失败隔离、cancel 后无子进程、日志中无 fixture secret。

- [ ] **Step 5: 运行完整回归**

```bash
pnpm test
pnpm test:coverage
pnpm lint
pnpm typecheck
```

Expected: M1/M2 全部通过，覆盖率达到项目阈值。

- [ ] **Step 6: 提交 e2e**

```bash
git add tests/fixtures/extensions tests/e2e/m2-extension-demo.test.ts vitest.config.ts
git commit -m "test(m2-phase8): cover the complete extension workflow"
```

### Task 18: 跨平台 CI、性能与文档收尾

**Files:**

- Create: `.github/workflows/ci.yml`
- Create: `tests/performance/extensions.ts`
- Create: `tests/performance/extensions.test.ts`
- Modify: `package.json`
- Modify: `README.md`
- Modify: `AGENTS.md`
- Modify: `CLAUDE.md`
- Modify: `docs/M2/CHECKLIST.md`

- [ ] **Step 1: 增加 CI matrix**

`.github/workflows/ci.yml` 至少包含：

```yaml
strategy:
  matrix:
    os: [ubuntu-latest, macos-latest, windows-latest]
    node: [20, 24]
steps:
  - uses: actions/checkout@v4
  - uses: pnpm/action-setup@v4
    with:
      version: 10
  - uses: actions/setup-node@v4
    with:
      node-version: ${{ matrix.node }}
      cache: pnpm
  - run: pnpm install --frozen-lockfile
  - run: pnpm typecheck
  - run: pnpm lint
  - run: pnpm test
```

Coverage 只在 Ubuntu + Node 24 单独 job 运行，避免六份重复报告。

- [ ] **Step 2: 写性能测试**

`extensions.ts` 复用 M1 nearest-rank helper，预热 5 次、采集 30 次，输出：

- 无配置 Extension Runtime 装配 P95；
- debounce 结束后的本地 generation build P95；
- no-op Hook 框架开销 P95。

阈值分别为 100ms、500ms、100ms；不把 MCP 网络连接计入本地 reload 指标。

- [ ] **Step 3: 添加运行命令并验证**

`package.json` 增加：

```json
{
  "performance:extensions": "tsx tests/performance/extensions.ts"
}
```

Run:

```bash
pnpm performance:extensions
pnpm test tests/performance/extensions.test.ts
```

- [ ] **Step 4: 更新 README 和项目指令**

README 增加 settings、STDIO、HTTP Header env、Command、Skill、Hook、reload、组合 Demo、故障排查。
AGENTS/CLAUDE 更新启动链、ToolRegistryView、generation lease、MCP/Hook 凭据和测试命令。

- [ ] **Step 5: 逐项执行 CHECKLIST**

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm test:coverage
pnpm performance:local
pnpm performance:extensions
```

Expected: 全部门禁通过；三平台 CI 绿色；`docs/M2/CHECKLIST.md` 每个 `[x]` 均有命令、测试或
人工记录作为证据。

- [ ] **Step 6: 提交 M2 收尾**

```bash
git add .github tests/performance package.json README.md AGENTS.md CLAUDE.md docs/M2/CHECKLIST.md
git commit -m "docs(m2-phase8): complete extension runtime acceptance"
```

### Task 19: LLM stream idle timeout（M2-DEV-039）

**Files:**

- Modify: `src/llm/anthropic-protocol-adapter.ts`
- Modify: `src/llm/errors.ts`
- Modify: `tests/llm/adapter.test.ts`
- Modify: `docs/M2/SPEC.md`
- Modify: `docs/M2/CHECKLIST.md`
- Modify: `docs/M2/HANDOFF.md`

- [x] **Step 1: 先写失败测试**

使用 Vitest fake timers 覆盖首事件超过 idle timeout、每个 event 重置 timeout、总时长超过 timeout
但持续有事件，以及外部 Abort reason 优先。确认基线至少有一个测试失败。

- [x] **Step 2: 在协议适配器的原始 stream 边界实现**

默认连续 120 秒无原始 provider event 时 Abort SDK signal 并产生可恢复的
`StreamIdleTimeoutError`；首事件前可重试，见过任一原始 event 后不可重试。不得给 Agent Loop
增加 Provider 判断或总时长 timeout。

- [x] **Step 3: 验证 retry 边界**

首事件前 timeout 允许现有 `withPreStreamRetry` 决策；收到任意 event 后 timeout 不得自动重试。

- [x] **Step 4: 运行聚焦与完整门禁**

```bash
pnpm test tests/llm/adapter.test.ts tests/llm/retry.test.ts
pnpm typecheck
pnpm lint
pnpm test
pnpm test:coverage
```

---

## 执行总门禁

每个 Task 完成时运行对应聚焦测试；每个 Phase 完成时运行：

```bash
pnpm typecheck
pnpm lint
pnpm test
```

M2 完成前运行：

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm test:coverage
pnpm performance:local
pnpm performance:extensions
```

实现期间不得打破以下 M1 边界：

- Agent Loop 不导入具体 LLM 或 MCP SDK；
- system prompt 只放稳定规则；
- opaque block 不进入 TUI、普通日志或明文 snapshot；
- WriteFile/EditFile/Bash 不自动重试；
- 一个 active Turn + 一个 pending message；
- 所有工具只经 ToolRegistryView 执行。
