import { Box, Text, useApp, useInput } from 'ink';
import Spinner from 'ink-spinner';
import { type ReactElement, useCallback, useState, useSyncExternalStore } from 'react';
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
  readonly extensionProjection?: ExtensionProjection | (() => ExtensionProjection) | null;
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
  const projection = useProjection(props);
  const extensions = useExtensions(projection);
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
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold>ContextWeftCode</Text>
      {conversation.state.messages.map((message, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: conversation history is append-only and never reordered
        <MessageView key={`${message.role}-${index}`} message={message} />
      ))}
      {agentUi.state.items.map((item, index) =>
        item.type === 'tool' ? (
          <Box key={item.id} flexDirection="column">
            <ToolCall name={item.name} input={item.input} />
            {item.result !== undefined ? (
              <Text color={item.result.is_error ? COLORS.error : COLORS.success}>
                {`${item.result.is_error ? '❌' : '✅'} ${item.result.content}`}
              </Text>
            ) : null}
          </Box>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: streamed text items are append-only
          <Text key={`stream-text-${index}`}>{item.text}</Text>
        ),
      )}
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
      {exiting ? (
        <Text>{summarizeSession(conversation.state.messages)}</Text>
      ) : (
        <>
          <InputBox value={input} onChange={setInput} onSubmit={submit} />
          <Text dimColor>Ctrl+O newline · Ctrl+C cancel/exit</Text>
        </>
      )}
      {projection !== null ? (
        <ExtensionStatus
          generationId={projection.generationId}
          servers={projection.serverSummaries}
          activeSkillNames={projection.activeSkillNames}
          notices={[
            ...projection.notices,
            ...(projection.lastReloadError !== undefined
              ? [`Reload failed: ${projection.lastReloadError}`]
              : []),
          ]}
        />
      ) : null}
    </Box>
  );
}

/** Subscribes the App to runtime revisions and rebuilds the active projection. */
function useProjection(props: AppProps): ExtensionProjection | null {
  const runtime = props.extensions?.runtime;
  const subscribe = useCallback(
    (listener: () => void) => runtime?.subscribe(listener) ?? (() => undefined),
    [runtime],
  );
  const getSnapshot = useCallback(() => runtime?.status.revision ?? 0, [runtime]);
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const source = props.extensionProjection;
  if (typeof source === 'function') return source();
  return source ?? null;
}
