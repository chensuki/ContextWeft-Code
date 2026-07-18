import { Box, Text, useInput, usePaste } from 'ink';
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react';
import {
  createInputEditorState,
  graphemeAt,
  type InputEditorAction,
  reduceInputEditor,
} from '../input-editor.js';

type InputBoxProps = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: (value: string) => void;
};

function cursorText(value: string, cursorOffset: number): ReactElement {
  const current = graphemeAt(value, cursorOffset);
  const visibleCursor = current === '' || current === '\n' ? ' ' : current;
  const suffixOffset = current === '\n' ? cursorOffset : cursorOffset + current.length;
  return (
    <Text wrap="wrap">
      {value.slice(0, cursorOffset)}
      <Text inverse>{visibleCursor}</Text>
      {value.slice(suffixOffset)}
    </Text>
  );
}

function actionForKey(key: {
  readonly leftArrow: boolean;
  readonly rightArrow: boolean;
  readonly upArrow: boolean;
  readonly downArrow: boolean;
  readonly backspace: boolean;
  readonly delete: boolean;
  readonly home: boolean;
  readonly end: boolean;
}): InputEditorAction | null {
  if (key.leftArrow) return { type: 'left' };
  if (key.rightArrow) return { type: 'right' };
  if (key.upArrow) return { type: 'up' };
  if (key.downArrow) return { type: 'down' };
  if (key.backspace) return { type: 'backspace' };
  if (key.delete) return { type: 'delete' };
  if (key.home) return { type: 'home' };
  if (key.end) return { type: 'end' };
  return null;
}

/** Renders a controlled, grapheme-safe multiline terminal input. */
export function InputBox(props: InputBoxProps): ReactElement {
  const [editor, setEditor] = useState(() => createInputEditorState(props.value));
  const editorRef = useRef(editor);
  const apply = useCallback(
    (action: InputEditorAction): void => {
      const base = editorRef.current;
      const next = reduceInputEditor(base, action);
      editorRef.current = next;
      setEditor(next);
      if (next.value !== base.value) props.onChange(next.value);
    },
    [props.onChange],
  );
  useEffect(() => {
    if (editorRef.current.value === props.value) return;
    const next = createInputEditorState(props.value, editorRef.current.cursorOffset);
    editorRef.current = next;
    setEditor(next);
  }, [props.value]);
  useInput((input, key) => {
    if (key.eventType === 'release') return;
    if (key.return) {
      props.onSubmit(editorRef.current.value);
      return;
    }
    if (key.ctrl && input.toLowerCase() === 'o') {
      apply({ type: 'insert', text: '\n' });
      return;
    }
    const action = actionForKey(key);
    if (action !== null) {
      apply(action);
      return;
    }
    if (key.ctrl || key.meta || key.super || key.hyper || key.tab || key.escape) return;
    if (input.length > 0) apply({ type: 'insert', text: input });
  });
  usePaste((text) => apply({ type: 'insert', text }));
  return (
    <Box borderStyle="round" paddingX={1}>
      <Text>&gt; </Text>
      {cursorText(editor.value, editor.cursorOffset)}
    </Box>
  );
}
