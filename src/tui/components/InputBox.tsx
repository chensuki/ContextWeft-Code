import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import type { ReactElement } from 'react';

/** Appends the M1 multiline control sequence to a controlled input value. */
export function appendMultiline(value: string): string {
  return `${value}\n`;
}

export function InputBox(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: (value: string) => void;
}): ReactElement {
  useInput((input, key) => {
    if (key.ctrl && input.toLowerCase() === 'o') props.onChange(appendMultiline(props.value));
  });
  return (
    <Box borderStyle="round" paddingX={1}>
      <Text>&gt; </Text>
      <TextInput value={props.value} onChange={props.onChange} onSubmit={props.onSubmit} />
    </Box>
  );
}
