export interface InputEditorState {
  readonly value: string;
  readonly cursorOffset: number;
  readonly preferredColumn: number | null;
}

export type InputEditorAction =
  | { readonly type: 'insert'; readonly text: string }
  | { readonly type: 'left' | 'right' | 'up' | 'down' | 'backspace' | 'delete' }
  | { readonly type: 'home' | 'end' };

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function graphemeBoundaries(value: string): readonly number[] {
  const boundaries = [0];
  for (const part of GRAPHEME_SEGMENTER.segment(value)) {
    boundaries.push(part.index + part.segment.length);
  }
  return boundaries;
}

function floorBoundary(value: string, offset: number): number {
  const bounded = Math.max(0, Math.min(offset, value.length));
  let result = 0;
  for (const boundary of graphemeBoundaries(value)) {
    if (boundary > bounded) break;
    result = boundary;
  }
  return result;
}

function previousBoundary(value: string, offset: number): number {
  const cursor = floorBoundary(value, offset);
  let result = 0;
  for (const boundary of graphemeBoundaries(value)) {
    if (boundary >= cursor) break;
    result = boundary;
  }
  return result;
}

function nextBoundary(value: string, offset: number): number {
  const cursor = floorBoundary(value, offset);
  return graphemeBoundaries(value).find((boundary) => boundary > cursor) ?? value.length;
}

function lineRange(
  value: string,
  cursorOffset: number,
): {
  readonly start: number;
  readonly end: number;
} {
  const start = value.lastIndexOf('\n', Math.max(0, cursorOffset - 1)) + 1;
  const newline = value.indexOf('\n', start);
  return { start, end: newline === -1 ? value.length : newline };
}

function graphemeColumn(value: string, start: number, cursorOffset: number): number {
  return [...GRAPHEME_SEGMENTER.segment(value.slice(start, cursorOffset))].length;
}

function offsetAtColumn(value: string, start: number, end: number, column: number): number {
  const segments = [...GRAPHEME_SEGMENTER.segment(value.slice(start, end))];
  const segment = segments[column];
  return segment === undefined ? end : start + segment.index;
}

function moveVertical(state: InputEditorState, direction: -1 | 1): InputEditorState {
  const current = lineRange(state.value, state.cursorOffset);
  const targetStart =
    direction === -1
      ? state.value.lastIndexOf('\n', Math.max(0, current.start - 2)) + 1
      : current.end + 1;
  if (direction === -1 && current.start === 0) return state;
  if (direction === 1 && current.end === state.value.length) return state;
  const targetNewline = state.value.indexOf('\n', targetStart);
  const targetEnd = targetNewline === -1 ? state.value.length : targetNewline;
  const preferred =
    state.preferredColumn ?? graphemeColumn(state.value, current.start, state.cursorOffset);
  return {
    ...state,
    cursorOffset: offsetAtColumn(state.value, targetStart, targetEnd, preferred),
    preferredColumn: preferred,
  };
}

function replaceRange(
  state: InputEditorState,
  start: number,
  end: number,
  replacement: string,
): InputEditorState {
  const value = `${state.value.slice(0, start)}${replacement}${state.value.slice(end)}`;
  return {
    value,
    cursorOffset: floorBoundary(value, start + replacement.length),
    preferredColumn: null,
  };
}

/** Creates a grapheme-aligned editor state for a controlled input value. */
export function createInputEditorState(
  value: string,
  cursorOffset: number = value.length,
): InputEditorState {
  return { value, cursorOffset: floorBoundary(value, cursorOffset), preferredColumn: null };
}

/** Applies one immutable editing action to a multiline input state. */
export function reduceInputEditor(
  state: InputEditorState,
  action: InputEditorAction,
): InputEditorState {
  if (action.type === 'insert') {
    return replaceRange(state, state.cursorOffset, state.cursorOffset, action.text);
  }
  if (action.type === 'left') {
    return {
      ...state,
      cursorOffset: previousBoundary(state.value, state.cursorOffset),
      preferredColumn: null,
    };
  }
  if (action.type === 'right') {
    return {
      ...state,
      cursorOffset: nextBoundary(state.value, state.cursorOffset),
      preferredColumn: null,
    };
  }
  if (action.type === 'up') return moveVertical(state, -1);
  if (action.type === 'down') return moveVertical(state, 1);
  if (action.type === 'backspace') {
    const start = previousBoundary(state.value, state.cursorOffset);
    return replaceRange(state, start, state.cursorOffset, '');
  }
  if (action.type === 'delete') {
    return replaceRange(
      state,
      state.cursorOffset,
      nextBoundary(state.value, state.cursorOffset),
      '',
    );
  }
  const range = lineRange(state.value, state.cursorOffset);
  return {
    ...state,
    cursorOffset: action.type === 'home' ? range.start : range.end,
    preferredColumn: null,
  };
}

/** Returns the complete grapheme under the caret, or an empty string at end-of-input. */
export function graphemeAt(value: string, cursorOffset: number): string {
  const start = floorBoundary(value, cursorOffset);
  return value.slice(start, nextBoundary(value, start));
}
