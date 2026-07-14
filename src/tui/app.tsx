import { Box, Text, useApp, useInput } from 'ink';
import Spinner from 'ink-spinner';
import { type ReactElement, useCallback, useEffect, useState } from 'react';
import { runAgentTurn } from '../core/agent-loop/loop.js';
import type { ToolRegistry } from '../core/tool-registry/index.js';
import type { LlmClient } from '../llm/types.js';
import { COLORS } from './colors.js';
import { InputBox } from './components/InputBox.js';
import { MessageView } from './components/Message.js';
import { ToolCall } from './components/ToolCall.js';
import { summarizeSession } from './conversation-state.js';
import { useAgentTurn } from './hooks/useAgentTurn.js';
import { type ConversationRunner, useConversation } from './hooks/useConversation.js';

export interface AppProps {
  readonly llmClient: LlmClient;
  readonly toolRegistry: ToolRegistry;
  readonly systemPrompt: string;
  readonly cwd: string;
}

function createRunner(
  props: AppProps,
  onEvent: ReturnType<typeof useAgentTurn>['onEvent'],
  onStart: () => void,
): ConversationRunner {
  return {
    run: (messages, userMessage, abortSignal) => {
      onStart();
      return runAgentTurn({
        ...props,
        messages,
        userMessage,
        abortSignal,
        onEvent,
      });
    },
  };
}

function useExitControl(status: 'idle' | 'running', cancel: () => void): boolean {
  const { exit } = useApp();
  const [exiting, setExiting] = useState(false);
  useInput((value, key) => {
    if (!key.ctrl || value.toLowerCase() !== 'c') return;
    if (status === 'running') cancel();
    else setExiting(true);
  });
  useEffect(() => {
    if (exiting) exit();
  }, [exit, exiting]);
  return exiting;
}

/** Renders the interactive M1 terminal conversation. */
export function App(props: AppProps): ReactElement {
  const [input, setInput] = useState('');
  const agentUi = useAgentTurn();
  const conversation = useConversation(createRunner(props, agentUi.onEvent, agentUi.reset));
  const exiting = useExitControl(conversation.state.status, conversation.cancel);
  const submit = useCallback(
    (value: string) => {
      if (!value.trim()) return;
      conversation.submit(value);
      setInput('');
    },
    [conversation.submit],
  );
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold>ContextWeftCode M1</Text>
      {conversation.state.messages.map((message, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: conversation history is append-only and never reordered
        <MessageView key={`${message.role}-${index}`} message={message} />
      ))}
      {agentUi.state.toolCalls.map((call) => (
        <ToolCall key={call.id} name={call.name} />
      ))}
      {agentUi.state.text ? <Text>{agentUi.state.text}</Text> : null}
      {conversation.state.status === 'running' ? (
        <Text>
          <Spinner type="dots" /> Working…
        </Text>
      ) : null}
      {conversation.state.notice ? (
        <Text color={COLORS.notice}>{conversation.state.notice}</Text>
      ) : null}
      {exiting ? (
        <Text>{summarizeSession(conversation.state.messages)}</Text>
      ) : (
        <>
          <InputBox value={input} onChange={setInput} onSubmit={submit} />
          <Text dimColor>Ctrl+O newline · Ctrl+C cancel/exit</Text>
        </>
      )}
    </Box>
  );
}
