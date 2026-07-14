import { createHash } from 'node:crypto';
import type { McpToolDefinition } from './types.js';

/**
 * Maximum length of a local tool name (SPEC §10.4).
 *
 * The cap matches the conservative LLM Function Calling tool-name limit used
 * across providers; names that would exceed it fall back to a hashed form.
 */
export const MAX_LOCAL_TOOL_NAME_LENGTH = 64;

/** Local-name prefix that carries the MCP namespace (SPEC §10.4). */
export const MCP_NAME_PREFIX = 'mcp__';

/** Characters allowed inside the tool-specific portion of a local name. */
const TOOL_NAME_BODY_PATTERN = /^[A-Za-z0-9_-]+$/u;

/** Length of the SHA-256 hex suffix appended to hashed names. */
const HASH_SUFFIX_LENGTH = 8;

class ToolNameCollisionError extends Error {
  constructor(serverId: string, localName: string) {
    super(`MCP tool name collision on server "${serverId}": multiple tools map to "${localName}"`);
    this.name = 'ToolNameCollisionError';
  }
}

/** Returns the static `mcp__<serverId>__` prefix shared by every local name. */
function serverPrefix(serverId: string): string {
  return `${MCP_NAME_PREFIX}${serverId}__`;
}

/** Returns true when a tool name is already a valid local-name body. */
function isValidToolNameBody(toolName: string): boolean {
  return TOOL_NAME_BODY_PATTERN.test(toolName);
}

/** Lower-cases and replaces every disallowed character run with a hyphen. */
function sanitizeToolName(toolName: string): string {
  return toolName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

/** Returns the first 8 hex characters of the SHA-256 digest of the input. */
function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, HASH_SUFFIX_LENGTH);
}

/**
 * Computes the budget available for the sanitized body so the fully assembled
 * `mcp__<serverId>__<body>__<hash>` form never exceeds the cap.
 */
function hashedBodyBudget(serverId: string): number {
  // serverPrefix + body + "__" + hashSuffix
  const overhead = serverPrefix(serverId).length + 2 + HASH_SUFFIX_LENGTH;
  return Math.max(0, MAX_LOCAL_TOOL_NAME_LENGTH - overhead);
}

/**
 * Builds the hashed fallback name for an invalid or over-long tool name.
 *
 * The sanitized body is truncated to its budget so the total length stays within
 * the cap; the SHA-256 suffix guarantees stability and keeps distinct names
 * distinct even when their sanitized prefixes collide.
 */
function buildHashedLocalName(serverId: string, originalToolName: string): string {
  const sanitized = sanitizeToolName(originalToolName) || 'tool';
  const budget = hashedBodyBudget(serverId);
  const truncated = sanitized.slice(0, Math.max(1, budget));
  return `${serverPrefix(serverId)}${truncated}__${shortHash(originalToolName)}`;
}

/**
 * Maps an MCP server tool name to its local `mcp__<serverId>__<toolName>` form
 * (SPEC §10.4).
 *
 * Valid short names are used verbatim (their original casing preserved). Names
 * that contain disallowed characters or would exceed
 * {@link MAX_LOCAL_TOOL_NAME_LENGTH} fall back to a legal prefix plus a stable
 * SHA-256 hex suffix. The mapping is deterministic for a given input.
 */
export function toLocalToolName(serverId: string, toolName: string): string {
  const direct = `${serverPrefix(serverId)}${toolName}`;
  if (isValidToolNameBody(toolName) && direct.length <= MAX_LOCAL_TOOL_NAME_LENGTH) {
    return direct;
  }
  return buildHashedLocalName(serverId, toolName);
}

/**
 * One entry in the per-server tool-name map. Only the names are retained: the
 * schema, description and input payload never live here so the map can be logged
 * or surfaced in `/mcp status` without leaking tool bodies.
 */
export interface McpToolNameEntry {
  /** Original tool name as reported by the server. */
  readonly originalName: string;
  /** Local namespaced name used by the ToolRegistry. */
  readonly localName: string;
}

/**
 * Read-only map keyed by the *original* server tool name, projecting to both
 * the registry-facing local name and the inverse mapping. Keying on the
 * original name matches discovery flow: the manager iterates server-reported
 * tools and needs each one's local name to register it.
 */
export type McpToolNameMap = ReadonlyMap<string, McpToolNameEntry>;

/**
 * Builds the original-to-local name map for every tool exposed by one server,
 * rejecting collisions up front (SPEC §10.4).
 *
 * Two original names mapping to the same local name means the candidate
 * generation cannot be built deterministically, so this throws a
 * {@link ToolNameCollisionError} carrying the offending local name. The thrown
 * error message intentionally avoids embedding tool schema or input.
 */
export function buildToolNameMap(
  serverId: string,
  definitions: readonly McpToolDefinition[],
): McpToolNameMap {
  const map = new Map<string, McpToolNameEntry>();
  const seenLocalNames = new Set<string>();
  for (const definition of definitions) {
    const localName = toLocalToolName(serverId, definition.name);
    if (seenLocalNames.has(localName)) throw new ToolNameCollisionError(serverId, localName);
    seenLocalNames.add(localName);
    map.set(definition.name, { originalName: definition.name, localName });
  }
  return map;
}
