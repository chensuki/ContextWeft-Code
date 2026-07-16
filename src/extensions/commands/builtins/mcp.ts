/**
 * Read-only MCP status projection consumed by the `/mcp` built-in commands
 * (SPEC §8.2). The router never touches a real MCP client: it asks the
 * provider for the already-redacted summaries that the runtime prepared for the
 * current generation. This keeps Header values, env and full response bodies
 * out of the display path (SPEC §13 redaction rules).
 */
export interface McpServerSummary {
  readonly id: string;
  readonly state: string;
  readonly toolCount: number;
  readonly toolNames?: readonly {
    readonly originalName: string;
    readonly localName: string;
  }[];
  /** Optional redacted reason for non-success states; never a credential. */
  readonly detail?: string;
}

/** Supplies the MCP server summary for the active generation. */
export interface McpStatusProvider {
  statuses(): readonly McpServerSummary[];
}

/**
 * Renders the `/mcp status` (and `/mcp list`) display.
 *
 * Each line carries only the server id, its connection state and the number of
 * tools it contributed. The runtime is responsible for ensuring `detail`
 * already excludes credentials, so this function treats it as opaque text.
 */
export function describeMcpStatus(servers: readonly McpServerSummary[]): string {
  if (servers.length === 0) {
    return 'No MCP servers configured.';
  }
  const lines: string[] = ['MCP servers:'];
  for (const server of servers) {
    const detail = server.detail !== undefined ? ` (${server.detail})` : '';
    lines.push(
      `  ${server.id} — ${server.state}, ${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}${detail}`,
    );
    for (const toolName of server.toolNames ?? []) {
      lines.push(`    ${toolName.originalName} -> ${toolName.localName}`);
    }
  }
  return lines.join('\n');
}
