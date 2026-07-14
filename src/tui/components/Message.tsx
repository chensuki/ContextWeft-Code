import { Box, Text } from 'ink';
import type { ReactElement } from 'react';
import type { ContentBlock, Message } from '../../core/types.js';
import { COLORS } from '../colors.js';
import { ToolCall } from './ToolCall.js';

function blockView(block: ContentBlock, index: number): ReactElement | null {
  if (block.type === 'opaque_llm') return null;
  if (block.type === 'text') return <Text key={index}>{block.text}</Text>;
  if (block.type === 'tool_use') {
    return <ToolCall key={index} name={block.name} input={block.input} />;
  }
  return (
    <Text key={index} color={block.is_error ? COLORS.error : COLORS.success}>
      {`${block.is_error ? '❌' : '✅'} ${block.content}`}
    </Text>
  );
}

/** Renders only user-visible messages and blocks. */
export function MessageView(props: { readonly message: Message }): ReactElement | null {
  if (props.message.visibility === 'internal') return null;
  const label =
    props.message.role === 'user' ? (
      <Text color={COLORS.user} bold>
        You
      </Text>
    ) : (
      <Text>Agent</Text>
    );
  return (
    <Box flexDirection="column" marginBottom={1}>
      {label}
      {typeof props.message.content === 'string' ? (
        <Text>{props.message.content}</Text>
      ) : (
        props.message.content.map((block, index) => blockView(block, index))
      )}
    </Box>
  );
}
