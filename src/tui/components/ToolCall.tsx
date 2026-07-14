import { Text } from 'ink';
import type { ReactElement } from 'react';
import { redactSensitive } from '../../lib/logger.js';
import { COLORS } from '../colors.js';

export function ToolCall(props: { readonly name: string; readonly input?: unknown }): ReactElement {
  const serialized = props.input === undefined ? '' : JSON.stringify(redactSensitive(props.input));
  const summary = serialized.length > 120 ? `${serialized.slice(0, 117)}...` : serialized;
  return <Text color={COLORS.tool}>{`🔧 ${props.name}${summary ? `(${summary})` : ''}`}</Text>;
}
