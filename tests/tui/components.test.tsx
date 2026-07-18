// @vitest-environment jsdom
import { Text } from 'ink';
import { render } from 'ink-testing-library';
import { type ReactElement, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { InputBox } from '../../src/tui/components/InputBox.js';
import { MessageView } from '../../src/tui/components/Message.js';
import { ToolCall } from '../../src/tui/components/ToolCall.js';
import type { Message } from '../../src/core/types.js';

function InputHarness(props: { readonly onSubmit: (value: string) => void }): ReactElement {
  const [value, setValue] = useState('');
  return <InputBox value={value} onChange={setValue} onSubmit={props.onSubmit} />;
}

function flushInput(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

async function writeInput(stdin: { write(data: string): void }, data: string): Promise<void> {
  stdin.write(data);
  await flushInput();
}

describe('InputBox', () => {
  it('inserts Ctrl+O newline at the caret without inserting the letter o', async () => {
    const submitted: string[] = [];
    const { stdin } = render(<InputHarness onSubmit={(value) => submitted.push(value)} />);

    for (const character of 'abc') await writeInput(stdin, character);
    await writeInput(stdin, '\u001B[D');
    await writeInput(stdin, '\u001B[D');
    await writeInput(stdin, '\u000F');
    await writeInput(stdin, '\r');

    expect(submitted).toEqual(['a\nbc']);
  });

  it('preserves a complete bracketed multiline paste on submit', async () => {
    const submitted: string[] = [];
    const { stdin } = render(<InputHarness onSubmit={(value) => submitted.push(value)} />);
    const pasted = '已完成所有任务：\n\n1. 创建文件\n2. 阅读文档\n3. 写入总结';

    await writeInput(stdin, `\u001B[200~${pasted}\u001B[201~`);
    await writeInput(stdin, '\r');

    expect(submitted).toEqual([pasted]);
  });

  it('moves vertically within multiline input while preserving the preferred column', async () => {
    const submitted: string[] = [];
    const { stdin } = render(<InputHarness onSubmit={(value) => submitted.push(value)} />);

    await writeInput(stdin, '\u001B[200~abcd\nx\nwxyz\u001B[201~');
    await writeInput(stdin, '\u001B[A');
    await writeInput(stdin, '\u001B[A');
    await writeInput(stdin, 'Z');
    await writeInput(stdin, '\r');

    expect(submitted).toEqual(['abcdZ\nx\nwxyz']);
  });

  it('backspaces one Unicode grapheme instead of corrupting an emoji', async () => {
    const submitted: string[] = [];
    const { stdin } = render(<InputHarness onSubmit={(value) => submitted.push(value)} />);

    await writeInput(stdin, '\u001B[200~👩‍💻\u001B[201~');
    await writeInput(stdin, '\u007F');
    await writeInput(stdin, '\r');

    expect(submitted).toEqual(['']);
  });
});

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
        {
          type: 'tool_result',
          tool_use_id: 't2',
          content: 'boom',
          is_error: true,
          is_recoverable: true,
        },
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
