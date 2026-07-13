# M1 多厂商 LLM 接入设计

**状态:** 已批准，待书面复核  
**日期:** 2026-07-13  
**范围:** M1 的 LLM 配置、协议适配、消息往返与兼容性验证

## 1. 背景与决策

M1 首批支持 Anthropic、GLM、DeepSeek 和 MiniMax。四家均提供 Anthropic Messages 兼容接口，因此 M1 不引入 OpenAI SDK，也不为每家厂商分别实现适配器。

M1 使用一个 SDK 无关的内部接口 `LlmClient`，其下只有一个 `AnthropicProtocolAdapter`。厂商差异由只包含连接信息和认证方式的 `ProviderProfile` 表达。每次进程启动只激活一个 Provider；运行期间不切换 Provider 或模型。

该决策保留了未来增加其他协议的边界，但不提前实现第二套协议、模型路由、能力发现或动态切换。

## 2. 目标与非目标

### 2.1 目标

- 使用同一套 Agent Loop 调用四家 Provider。
- 使用统一环境变量选择 Provider、模型和凭据。
- 隔离 SDK 事件、认证方式和厂商错误，避免泄漏到 Agent Loop。
- 正确处理流式文本、Tool Calling、碎片化工具参数和多轮工具结果。
- 原样保存模型要求回传的非展示内容块，保证推理模型的多轮工具调用连续性。
- 通过离线契约测试证明四家兼容响应都能映射到相同内部事件。

### 2.2 非目标

- 运行期间切换 Provider 或模型。
- 同时配置和管理多个 Provider 凭据。
- 自动获取模型列表或自动选择模型。
- OpenAI Chat Completions / Responses 协议。
- Thinking 内容的展示、开关或编辑。
- Prompt Cache、模型降级、负载均衡和跨 Provider 故障转移。
- 任意第三方 Provider 插件系统。

## 3. 方案比较

### 3.1 采用：单 Anthropic 协议适配器

所有 Provider 共用 `@anthropic-ai/sdk` 和 `AnthropicProtocolAdapter`。`ProviderProfile` 决定默认 Base URL 和 SDK 认证选项。

该方案复用程度最高，不增加运行时依赖，同时保留 Agent Loop 与 SDK 的隔离。

### 3.2 不采用：Agent Loop 直接调用 Anthropic SDK

该方案文件更少，但会让 SDK 消息类型、流事件和错误类型进入核心循环。以后升级 SDK、处理兼容差异或增加第二种协议时，需要修改 Agent Loop。

### 3.3 暂不采用：Anthropic 与 OpenAI 双协议适配

双协议可以覆盖更多网关和本地模型，但四个首批 Provider 已满足 Anthropic Messages 接入要求。M1 增加第二套流解析和 Tool Calling 映射没有直接消费者。

## 4. 架构

```text
TUI
  -> runAgentTurn()
     -> LlmClient
        -> AnthropicProtocolAdapter
           -> @anthropic-ai/sdk
              -> selected Provider endpoint

loadLlmConfig(process.env)
  -> resolveProviderProfile(provider)
  -> createLlmClient(config, profile)
```

### 4.1 组件职责

`loadLlmConfig`：读取和校验环境变量，返回不可变、已规范化且不包含默认 SDK 环境回退的配置。

`ProviderProfile`：描述厂商标识、默认 Base URL 和认证方式。它是静态数据，不包含请求流程或厂商专属业务逻辑。

`createLlmClient`：把通用配置和 Profile 映射成显式 SDK 构造参数，创建 `AnthropicProtocolAdapter`。

`AnthropicProtocolAdapter`：完成内部消息与 Anthropic Messages 格式互转、流事件归一化、错误映射和非展示内容块往返。

`Agent Loop`：只消费内部 `LlmClient`、消息和事件类型，不读取 Provider，不导入 `@anthropic-ai/sdk`。

## 5. 配置契约

```env
LLM_PROVIDER=glm
LLM_MODEL=<provider model id>
LLM_API_KEY=<provider credential>
LLM_BASE_URL=<optional override>
LOG_LEVEL=info
```

```ts
type LlmProvider = "anthropic" | "glm" | "deepseek" | "minimax";

interface LlmConfig {
  readonly provider: LlmProvider;
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly maxOutputTokens: number;
}

interface ProviderProfile {
  readonly id: LlmProvider;
  readonly defaultBaseUrl: string;
  readonly authMode: "api-key" | "auth-token";
}
```

### 5.1 Provider Profile

| Provider | 默认 Base URL | 认证映射 |
|---|---|---|
| `anthropic` | `https://api.anthropic.com` | SDK `apiKey` |
| `glm` | `https://open.bigmodel.cn/api/anthropic` | SDK `authToken` |
| `deepseek` | `https://api.deepseek.com/anthropic` | SDK `apiKey` |
| `minimax` | `https://api.minimaxi.com/anthropic` | SDK `apiKey` |

MiniMax 默认使用国内端点。国际站、反向代理或兼容网关通过 `LLM_BASE_URL` 显式覆盖。

### 5.2 校验规则

- `LLM_PROVIDER`、`LLM_MODEL` 和 `LLM_API_KEY` 均必填；缺失、空字符串或未知 Provider 在启动时失败。
- `LLM_MODEL` 不提供项目默认值，避免模型名称变化导致静默切换。
- `LLM_BASE_URL` 缺失时使用 Profile 默认值；提供时必须是绝对 HTTP(S) URL。
- 非回环地址必须使用 HTTPS；`http://localhost`、`http://127.0.0.1` 和 `http://[::1]` 仅用于本地兼容代理。
- 配置错误不得包含 API Key，不得发起网络请求。
- M1 不读取 `CLAUDE_MODEL`、`ANTHROPIC_API_KEY` 或厂商专属 Key 变量。

### 5.3 SDK 构造隔离

创建 SDK Client 时必须显式传入 `baseURL`、认证选项、项目 Logger 和 `maxRetries: 0`。

- `api-key` Profile 使用 `{ apiKey: config.apiKey, authToken: null }`。
- `auth-token` Profile 使用 `{ apiKey: null, authToken: config.apiKey }`。
- 显式传入另一个认证字段的 `null`，防止进程中残留的 `ANTHROPIC_API_KEY` 或 `ANTHROPIC_AUTH_TOKEN` 被 SDK 自动读取。
- SDK 内建重试关闭，由项目的首事件前重试策略统一管理，避免双重重试或流开始后的隐式重放。
- SDK 日志接入 `src/lib/logger.ts`，禁止 SDK 默认 Logger 绕开项目脱敏规则。

## 6. 内部协议与消息往返

`LlmClient` 继续暴露 SDK 无关的 `stream(request): AsyncIterable<LlmStreamEvent>`。核心事件至少包括：

- `text_delta`
- `tool_input_delta`
- `content_block_stop`
- `usage`
- `message_stop`
- `error`

Tool Use 的 JSON 参数只在对应 content block 完成后解析。非法或不完整 JSON 返回可恢复的 `ProtocolError`，不得执行工具。

### 6.1 非展示内容块

部分兼容 Provider 会返回 `thinking`、`redacted_thinking` 或签名字段，并要求后续多轮请求原样回传。M1 不解释或展示这些字段，但必须保存它们。

内部消息增加 SDK 无关的 opaque block：

```ts
type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

interface OpaqueLlmBlock {
  readonly type: "opaque_llm";
  readonly value: JsonValue;
}
```

约束如下：

- Adapter 只把模型响应中的受支持 JSON 内容块转换为 `OpaqueLlmBlock`。
- Agent Loop 按原始内容块顺序保存 text、tool-use 和 opaque block。
- TUI 不渲染 opaque block，工具调度器忽略 opaque block。
- 下一次请求由 Adapter 将 opaque block 原样还原到 assistant content 中。
- opaque block 不允许由普通用户输入构造，也不能被当作工具参数执行。
- 序列化、日志和测试快照不得输出隐藏推理正文；测试只验证结构、类型和哈希或占位值。

这属于协议完整性支持，不代表 M1 提供 Thinking 产品能力。

## 7. 请求与响应流程

1. 启动时读取通用 `LLM_*` 环境变量。
2. 根据 `LLM_PROVIDER` 取得 Profile，并解析最终 Base URL。
3. Factory 根据 `authMode` 显式构造 Anthropic SDK Client。
4. Agent Loop 创建内部 `LlmStreamRequest`，不包含任何 Provider 字段。
5. Adapter 转换 system、messages、tools 和 model，并发起流式 Messages 请求。
6. Adapter 把 SDK 事件转换为内部事件；Agent Loop 聚合文本和 Tool Use。
7. 同一响应内的所有内容块按模型返回顺序保存，工具结果按 Tool Use 顺序回填。
8. 如果模型继续调用工具，则完整历史再次经过 Adapter；opaque block 被原样回传。
9. 模型不再返回 Tool Use、用户取消或出现终止错误时，本 Turn 结束。

## 8. 错误、重试与取消

- SDK 和 Provider 错误统一映射为 `AuthError`、`RateLimitError`、`ContextLimitError`、`ProtocolError` 或通用 `LLMError`。
- 错误可以携带 Provider ID、HTTP 状态码和脱敏后的请求 ID，但不得携带凭据、Authorization Header 或完整响应正文。
- 429、可重试 5xx 和连接错误仅允许在收到首个流事件前重试，最多三次。
- 收到任何流事件后发生断流，返回可恢复错误，但不得自动重放请求。
- 一个 AbortSignal 贯穿 SDK 请求、重试等待和 Agent Turn；取消后必须清理流订阅和计时器。
- Provider 返回未知内容块或不一致的 Tool Use 序列时，Adapter 返回 `ProtocolError`，不得猜测或执行不完整工具调用。

## 9. 兼容性策略

“兼容 Anthropic Messages”不视为完全相同行为。M1 采用以下最小策略：

- 通用路径优先，禁止预先创建 `GlmAdapter`、`DeepSeekAdapter` 或 `MiniMaxAdapter`。
- Profile 只承载静态连接差异，不承载流解析分支。
- 只有离线契约测试或真实集成测试证明某 Provider 存在必要差异时，才允许在协议 Adapter 内加入有测试覆盖的最小分支。
- 如果差异已经改变消息或事件语义，应新增独立协议 Adapter，而不是继续堆叠 Provider 条件。
- M1 不做网络能力探测；配置校验只验证本地输入，模型是否支持流式 Tool Calling 由契约测试、集成测试和运行期协议错误共同保证。

## 10. 测试设计

### 10.1 单元测试

- 四个 Provider 的默认 Base URL 和认证映射。
- `LLM_*` 必填项、未知 Provider、空模型和非法 Base URL。
- 显式 `null` 隔离 SDK 默认环境变量。
- SDK 内建重试关闭且项目 Logger 被注入。
- Anthropic 流事件到内部事件的映射。
- 碎片化 Tool Use JSON 的聚合、完成后解析和非法 JSON 拒绝。
- 错误类型、可恢复性和敏感信息脱敏。
- AbortSignal 对请求和重试计时器的清理。
- opaque block 的顺序保持、隐藏和原样往返。

### 10.2 Provider 契约测试

为 Anthropic、GLM、DeepSeek、MiniMax 保存脱敏后的代表性 Anthropic SSE fixture，使用同一组断言验证：

- 纯文本流。
- 单个工具调用。
- 同一响应多个工具调用。
- 工具参数跨多个 delta。
- assistant 内容块与 tool-result 的多轮往返。
- thinking/签名等非展示内容块的原样往返。
- stop reason、usage 和请求 ID 映射。
- 认证、限流、上下文超限和非标准错误体。

Fixture 不包含真实凭据、真实用户输入或可恢复的隐藏推理正文。

### 10.3 真实集成测试

真实测试只运行当前进程通过 `LLM_PROVIDER` 选中的 Provider，并在存在完整 `LLM_*` 配置时启用。测试至少完成一次短文本响应和一次无副作用 Tool Calling；输出不得回显 Key 或隐藏推理内容。

真实 API 测试用于发现 Provider 漂移，不作为离线 `pnpm test` 的必需条件。

## 11. 文档修订范围

设计通过书面复核后，统一修订以下文件：

- `AGENTS.md` 与 `CLAUDE.md`：技术栈改为 Anthropic Messages 协议和四 Provider Profile；环境变量改为 `LLM_*`。
- `docs/ContextWeftCode-need.md`：移除“仅 Anthropic、M1 不含多模型后端”的矛盾表述，明确 M1 是单协议、多 Provider。
- `docs/M1/SPEC.md`：补充 Profile、认证映射、opaque block、配置和兼容边界。
- `docs/M1/TASKS.md`：把单厂商 Client 任务拆成配置、Factory、协议 Adapter 和四 Provider 契约 fixture。
- `docs/M1/CHECKLIST.md`：增加四 Provider 配置、环境隔离、契约矩阵和 opaque block 往返验收。
- `.env.example` 与 README：实现阶段使用通用 `LLM_*` 示例，不写入真实模型默认值或凭据。

## 12. 完成标准

- 文档中不存在 `CLAUDE_MODEL` 或“Anthropic 是唯一 M1 Provider”的有效配置要求。
- M1 运行时依赖仍只有 `@anthropic-ai/sdk`，不增加 `openai`。
- Agent Loop 和 TUI 不导入 SDK，也不包含 Provider 条件分支。
- 四个 Provider Profile 通过相同离线契约测试。
- 当前选中 Provider 的真实集成测试可按需执行。
- 多轮 Tool Calling 能保持所有必要内容块的顺序和协议完整性。
