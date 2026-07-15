import { Box, Text } from 'ink';
import type { ReactElement } from 'react';

/**
 * One redacted MCP server row (SPEC §10.2, §13). Only the server id, transport,
 * state and tool count are display-safe; header values, env, URL query, command
 * lines and full errors must never reach this projection.
 */
export interface ExtensionServerSummary {
  readonly id: string;
  readonly transport: 'stdio' | 'streamable-http';
  readonly state: string;
  readonly toolCount: number;
}

/**
 * Display-safe extension status projection (Task 15, SPEC §13).
 *
 * The runtime is responsible for redacting every field before constructing this
 * object. The component treats the data as opaque text and adds no further
 * secrets. Active skill bodies, header/env values and hook stdin are explicitly
 * out of scope — only skill *names* may appear here.
 */
export interface ExtensionStatusProps {
  /** Active generation id. */
  readonly generationId: number;
  /** Redacted MCP server summaries in stable config order. */
  readonly servers: readonly ExtensionServerSummary[];
  /** Names of the currently active skills (bodies excluded). */
  readonly activeSkillNames: readonly string[];
  /** Redacted, pre-formatted notices (e.g. reload deactivation text). */
  readonly notices: readonly string[];
}

/**
 * Renders a compact, redacted extension status block. Shown so the user can see
 * which MCP servers and skills back the active generation without any
 * credential-bearing data. Returns null when there is nothing to show.
 */
export function ExtensionStatus(props: ExtensionStatusProps): ReactElement | null {
  const { generationId, servers, activeSkillNames, notices } = props;
  const hasServers = servers.length > 0;
  const hasSkills = activeSkillNames.length > 0;
  const hasNotices = notices.length > 0;
  if (!hasServers && !hasSkills && !hasNotices) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text dimColor>{`Extensions · gen ${generationId}`}</Text>
      {hasServers ? (
        <Box flexDirection="column">
          {servers.map((server) => (
            <Text key={`${server.transport}-${server.id}`} dimColor>
              {`  ${server.id} [${server.transport}] ${server.state} · ${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}`}
            </Text>
          ))}
        </Box>
      ) : null}
      {hasSkills ? (
        <Text dimColor>{`  Active skills: ${activeSkillNames.join(', ')}`}</Text>
      ) : null}
      {hasNotices ? (
        <Box flexDirection="column">
          {notices.map((notice, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: notices are positional and append-only
            <Text key={`notice-${index}`} dimColor>{`  ${notice}`}</Text>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}
