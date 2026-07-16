import { describe, expect, it } from 'vitest';
import { normalizeMcpResult } from '../../../src/extensions/mcp/result-normalizer.js';
import type { McpCallResult } from '../../../src/extensions/mcp/types.js';

/** Builds a minimal CallToolResult with content defaults applied. */
function result(overrides: Partial<McpCallResult> = {}): McpCallResult {
  return {
    content: [],
    ...(overrides.isError !== undefined ? { isError: overrides.isError } : {}),
    ...(overrides.structuredContent !== undefined
      ? { structuredContent: overrides.structuredContent }
      : {}),
    ...(overrides.content !== undefined ? { content: overrides.content } : {}),
  };
}

describe('normalizeMcpResult content normalization', () => {
  it('keeps text content verbatim', () => {
    const normalized = normalizeMcpResult(
      result({ content: [{ type: 'text', text: 'hello world' }] }),
    );
    expect(normalized.content).toBe('hello world');
    expect(normalized.is_error).toBe(false);
    expect(normalized.is_recoverable).toBe(false);
  });

  it('concatenates multiple text blocks in order', () => {
    const normalized = normalizeMcpResult(
      result({
        content: [
          { type: 'text', text: 'first' },
          { type: 'text', text: 'second' },
        ],
      }),
    );
    expect(normalized.content).toContain('first');
    expect(normalized.content).toContain('second');
  });

  it('drops binary payloads but preserves bounded metadata', () => {
    const normalized = normalizeMcpResult(
      result({
        content: [{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(1000) }],
      }),
    );
    expect(normalized.content).toContain('image/png');
    expect(normalized.content).not.toContain('AAAA');
    expect(normalized.content).not.toContain('data');
  });

  it('reports audio mime without leaking the base64 payload', () => {
    const normalized = normalizeMcpResult(
      result({
        content: [{ type: 'audio', mimeType: 'audio/wav', data: 'BBBB' }],
      }),
    );
    expect(normalized.content).toContain('audio/wav');
    expect(normalized.content).not.toContain('BBBB');
  });

  it('preserves resource-link description metadata without reading a resource body', () => {
    const normalized = normalizeMcpResult(
      result({
        content: [
          {
            type: 'resource_link',
            uri: 'file:///demo.txt',
            name: 'demo',
            mimeType: 'text/plain',
            description: 'Project documentation',
          },
        ],
      }),
    );
    expect(normalized.content).toContain('file:///demo.txt');
    expect(normalized.content).toContain('demo');
    expect(normalized.content).toContain('text/plain');
    expect(normalized.content).toContain('Project documentation');
  });

  it('projects embedded resources with text without the full blob', () => {
    const normalized = normalizeMcpResult(
      result({
        content: [
          {
            type: 'resource',
            resource: { uri: 'file:///blob.bin', mimeType: 'application/octet-stream', blob: 'Z' },
          },
        ],
      }),
    );
    expect(normalized.content).toContain('file:///blob.bin');
    expect(normalized.content).toContain('application/octet-stream');
    expect(normalized.content).not.toContain('Z');
  });
});

describe('normalizeMcpResult structured content', () => {
  it('preserves stable structuredContent metadata', () => {
    const normalized = normalizeMcpResult(
      result({
        content: [{ type: 'text', text: 'summary' }],
        structuredContent: { rows: 3, tags: ['a', 'b'] },
      }),
    );
    expect(normalized.metadata).toMatchObject({
      structuredContent: { rows: 3, tags: ['a', 'b'] },
    });
  });
});

describe('normalizeMcpResult error mapping', () => {
  it('maps MCP isError to a non-recoverable tool error', () => {
    const normalized = normalizeMcpResult(
      result({ isError: true, content: [{ type: 'text', text: 'no access' }] }),
    );
    expect(normalized.is_error).toBe(true);
    expect(normalized.is_recoverable).toBe(false);
    expect(normalized.content).toContain('no access');
  });

  it('maps exceptions to a recoverable tool result without leaking the body', () => {
    const normalized = normalizeMcpResult(new Error('protocol violation'));
    expect(normalized.is_error).toBe(true);
    expect(normalized.is_recoverable).toBe(true);
    expect(normalized.content).toContain('protocol violation');
  });

  it('does not echo sensitive Authorization headers from error messages', () => {
    const normalized = normalizeMcpResult(new Error('Authorization: Bearer super-secret'));
    expect(normalized.content).not.toContain('super-secret');
  });
});

describe('normalizeMcpResult bounding', () => {
  it('truncates oversized output using a head/tail strategy under 50KiB', () => {
    const big = 'x'.repeat(60 * 1024);
    const normalized = normalizeMcpResult(result({ content: [{ type: 'text', text: big }] }));
    expect(normalized.content.length).toBeLessThanOrEqual(51 * 1024);
    expect(normalized.content).toContain('truncated');
    expect(normalized.content.startsWith('x')).toBe(true);
  });

  it('leaves small results untouched', () => {
    const normalized = normalizeMcpResult(result({ content: [{ type: 'text', text: 'tiny' }] }));
    expect(normalized.content).toBe('tiny');
  });
});
