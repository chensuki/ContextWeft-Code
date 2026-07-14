export const HOOK_EVENTS = ['SessionStart', 'SessionEnd', 'PreToolUse', 'PostToolUse'] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

export interface StdioMcpServerConfig {
  readonly enabled: boolean;
  readonly transport: 'stdio';
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly allowTools?: readonly string[];
  readonly denyTools?: readonly string[];
  readonly connectTimeoutMs?: number;
}

export interface StreamableHttpMcpServerConfig {
  readonly enabled: boolean;
  readonly transport: 'streamable-http';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly allowTools?: readonly string[];
  readonly denyTools?: readonly string[];
  readonly connectTimeoutMs?: number;
}

export type McpServerConfig = StdioMcpServerConfig | StreamableHttpMcpServerConfig;

export interface HookConfig {
  readonly command: string;
  readonly order?: number;
  readonly timeoutMs?: number;
}

export interface HookConfigByEvent {
  readonly SessionStart: Readonly<Record<string, HookConfig>>;
  readonly SessionEnd: Readonly<Record<string, HookConfig>>;
  readonly PreToolUse: Readonly<Record<string, HookConfig>>;
  readonly PostToolUse: Readonly<Record<string, HookConfig>>;
}

export interface ExtensionConfig {
  readonly schemaVersion: 1;
  readonly allowCommandOverrides: readonly string[];
  readonly mcpServers: Readonly<Record<string, McpServerConfig>>;
  readonly hooks: HookConfigByEvent;
}

export interface ExtensionConfigPaths {
  readonly userSettings: string;
  readonly projectSettings: string;
  readonly userCommands: string;
  readonly projectCommands: string;
  readonly userSkills: string;
  readonly projectSkills: string;
}

export interface ExtensionConfigLoadInput {
  readonly paths: ExtensionConfigPaths;
}

export interface ResolvedExtensionConfig {
  readonly config: ExtensionConfig;
  readonly paths: ExtensionConfigPaths;
}
