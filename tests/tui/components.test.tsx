// @vitest-environment jsdom
import { Text } from 'ink';
import { render } from 'ink-testing-library';
import { describe, expect, it } from 'vitest';
import { MessageView } from '../../src/tui/components/Message.js';
import { ToolCall } from '../../src/tui/components/ToolCall.js';
import type { Message } from '../../src/core/types.js';

describe('ToolCall', () => {
  it('renders the tool name and serialized input', () => {
    const { lastFrame } = render(<ToolCall name="ReadFile" input={{ file_path: 'a.txt' }} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('🔧 ReadFile');
    expect(frame).toContain('a.txt');
  });

  it('omits the parentheses when no input is provided', () => {
    const { lastFrame } = render(<ToolCall name="Glob" />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('🔧 Glob');
    expect(frame).not.toContain('(');
  });

  it('truncates oversized input to keep the line short', () => {
    const long = { detail: 'x'.repeat(300) };
    const { lastFrame } = render(<ToolCall name="Bash" input={long} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('...');
    // Truncated summary is bounded to 117 chars + ellipsis.
    expect(frame.length).toBeLessThan(200);
  });

  it('redacts credential-like keys in the rendered input', () => {
    const { lastFrame } = render(
      <ToolCall name="Bash" input={{ api_key: 'sk-secret-value-12345', command: 'echo hi' }} />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('sk-secret-value-12345');
    expect(frame).toContain('[REDACTED]');
  });
});

describe('MessageView', () => {
  it('renders nothing for internal (runtime context) messages', () => {
    const message: Message = {
      role: 'user',
      visibility: 'internal',
      content: '<runtime_context>secret-cwd</runtime_context>',
    };
    const { lastFrame } = render(<MessageView message={message} />);
    expect(lastFrame()).toBe('');
  });

  it('renders a plain user text message with a You label', () => {
    const message: Message = { role: 'user', content: 'hello there' };
    const { lastFrame } = render(<MessageView message={message} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('You');
    expect(frame).toContain('hello there');
  });

  it('does not render opaque_llm blocks', () => {
    const message: Message = {
      role: 'assistant',
      content: [
        { type: 'opaque_llm', value: { type: 'thinking', thinking: 'hidden reasoning' } },
        { type: 'text', text: 'visible answer' },
      ],
    };
    const { lastFrame } = render(<MessageView message={message} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('visible answer');
    expect(frame).not.toContain('hidden reasoning');
    expect(frame).not.toContain('opaque');
  });

  it('prefixes a successful tool result with ✅ and a failed one with ❌', () => {
    const ok: Message = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'all good', is_error: false }],
    };
    const bad: Message = {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't2', content: 'boom', is_error: true, is_recoverable: true },
      ],
    };
    const okFrame = render(<MessageView message={ok} />).lastFrame() ?? '';
    const badFrame = render(<MessageView message={bad} />).lastFrame() ?? '';
    expect(okFrame).toContain('✅');
    expect(okFrame).toContain('all good');
    expect(badFrame).toContain('❌');
    expect(badFrame).toContain('boom');
  });

  it('labels an all-tool-result message as Tool, not You', () => {
    const message: Message = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'out', is_error: false }],
    };
    const { lastFrame } = render(<MessageView message={message} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Tool');
  });

  it('renders a bare Text element as a sanity check for the harness', (): void => {
    const { lastFrame } = render(<Text>harness-ok</Text>);
    expect(lastFrame()).toBe('harness-ok');
  });
});
