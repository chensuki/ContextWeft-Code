import { Box, Text, useApp, useInput } from 'ink';
import Spinner from 'ink-spinner';
import { type ReactElement, useCallback, useState } from 'react';
import type { SessionExtensionController } from '../extensions/skills/session-state.js';
import { COLORS } from './colors.js';
import { ExtensionStatus } from './components/ExtensionStatus.js';
import { InputBox } from './components/InputBox.js';
import { MessageView } from './components/Message.js';
import { ToolCall } from './components/ToolCall.js';
import { summarizeSession } from './conversation-state.js';
import { useAgentTurn } from './hooks/useAgentTurn.js';
import { useConversation } from './hooks/useConversation.js';
import { type ExtensionProjection, useExtensions } from './hooks/useExtensions.js';
import {
  type AgentRunnerDependencies,
  createRunner,
  type ExtensionRuntimeHandle,
} from './runner.js';

export type AppProps = AgentRunnerDependencies & {
  /** Wired-up extension runtime; when omitted the TUI runs in M1 mode. */
  readonly extensions?: ExtensionRuntimeHandle;
  /** Generation projection driving the Slash Command router + status display. */
  readonly extensionProjection?: ExtensionProjection | null;
  /** Session skill controller; required to activate skills via `/skill use`. */
  readonly sessionController?: SessionExtensionController;
};

function useExitControl(status: 'idle' | 'running', cancel: () => void): boolean {
  const { exit } = useApp();
  const [exiting, setExiting] = useState(false);
  useInput((value, key) => {
    if (!key.ctrl || value.toLowerCase() !== 'c') return;
    if (status === 'running') cancel();
    else setExiting(true);
  });
  if (exiting) {
    queueMicrotask(() => exit());
  }
  return exiting;
}

/** Renders the interactive terminal conversation with M2 extension routing. */
export function App(props: AppProps): ReactElement {
  const [input, setInput] = useState('');
  const agentUi = useAgentTurn();
  const conversation = useConversation(
    createRunner(
      {
        llmClient: props.llmClient,
        toolRegistry: props.toolRegistry,
        systemPrompt: props.systemPrompt,
        cwd: props.cwd,
      },
      agentUi.onEvent,
      agentUi.reset,
      agentUi.reset,
      props.extensions,
    ),
  );
  const extensions = useExtensions(props.extensionProjection ?? null);
  const exiting = useExitControl(conversation.state.status, conversation.cancel);

  const submit = useCallback(
    (value: string) => {
      if (!value.trim()) return;
      setInput('');
      void extensions.submit(value, {
        submitMessage: conversation.submit,
        setState: conversation.update,
        getState: () => conversation.state,
        ...(props.sessionController !== undefined ? { session: props.sessionController } : {}),
        ...(props.extensions !== undefined
          ? {
              reload: async (): Promise<readonly string[]> => {
                const ext = props.extensions;
                if (ext === undefined) return [];
                const result = await ext.runtime.reload('manual');
                return result.notices;
              },
            }
          : {}),
      });
    },
    [
      conversation.submit,
      conversation.update,
      conversation.state,
      extensions,
      props.sessionController,
      props.extensions,
    ],
  );
  const projection = props.extensionProjection ?? null;
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold>ContextWeftCode</Text>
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
      {conversation.state.display ? <Text>{conversation.state.display}</Text> : null}
      {conversation.state.notice ? (
        <Text color={COLORS.notice}>{conversation.state.notice}</Text>
      ) : null}
      {extensions.lastNotice ? <Text color={COLORS.notice}>{extensions.lastNotice}</Text> : null}
      {projection !== null ? (
        <ExtensionStatus
          generationId={projection.generationId}
          servers={projection.serverSummaries}
          activeSkillNames={projection.activeSkillNames}
          notices={[]}
        />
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
