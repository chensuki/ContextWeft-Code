import { COMMAND_ID_PATTERN } from './types.js';
import type { ParsedCommandInput } from './types.js';

/**
 * Domain error raised when slash-command input cannot be parsed or a Markdown
 * template is missing a variable.
 *
 * Messages deliberately avoid embedding user-supplied text beyond the command
 * name and a generic usage hint: the parser may receive content the user
 * intended to keep private, and half-expanded bodies must never be echoed.
 */
export class CommandParseError extends Error {
  readonly commandName?: string;

  constructor(message: string, commandName?: string) {
    super(message);
    this.name = 'CommandParseError';
    // exactOptionalPropertyTypes: only assign when a real name exists so the
    // property stays genuinely absent rather than `undefined`.
    if (commandName !== undefined) {
      this.commandName = commandName;
    }
  }
}

/** Character positions where a quoted segment may legitimately terminate. */
const QUOTE_CHARS = new Set(['"', "'"]);

/**
 * Locates the first non-whitespace character of `input`. Returns -1 when the
 * input is empty or whitespace-only, so callers can decide whether the input is
 * a slash command at all without allocating a substring first.
 */
function firstNonWhitespaceIndex(input: string): number {
  for (let index = 0; index < input.length; index += 1) {
    if (!/\s/u.test(input[index] as string)) return index;
  }
  return -1;
}

interface CommandNameResult {
  readonly name: string;
  readonly restStart: number;
}

/**
 * Validates the command name token.
 *
 * The character class is checked against the identifier grammar after
 * lowercasing, so a user typing `/Help` still reaches the canonical `help`
 * builtin. We reject on the lowercased form so that genuinely illegal
 * characters (`!`, spaces embedded via quoting, etc.) surface as usage errors
 * before the router ever treats the input as a command.
 */
function readCommandName(input: string, start: number): CommandNameResult {
  let end = start;
  while (end < input.length && !/\s/u.test(input[end] as string)) end += 1;
  const rawName = input.slice(start, end);
  const name = rawName.toLowerCase();
  if (!COMMAND_ID_PATTERN.test(name)) {
    throw new CommandParseError(
      `Invalid command name "${rawName}". Usage: /<name> [args]`,
      rawName,
    );
  }
  return { name, restStart: end };
}

/** Reads the remainder of the line after the command name, verbatim. */
function readRawArgs(input: string, restStart: number): string {
  let argsStart = restStart;
  while (argsStart < input.length && /\s/u.test(input[argsStart] as string)) {
    argsStart += 1;
  }
  return input.slice(argsStart);
}

/**
 * Tokenizes the raw argument segment into positional and named tokens.
 *
 * Grammar (SPEC §8.4):
 *   token        := positional | flag | quoted
 *   positional   := <chars until whitespace, unless quoted>
 *   flag         := '--' (terminates named parsing) | ('--' name) ('=' value)?
 *   quoted       := ('"' | "'") ... matching closer, allowing inner spaces
 *
 * The function returns the remaining input slice so that the raw `args` string
 * stays byte-for-byte identical to what the user typed.
 */
interface TokenizeResult {
  readonly positionals: readonly string[];
  readonly named: Readonly<Record<string, string>>;
}

function tokenizeArguments(args: string, commandName: string): TokenizeResult {
  const positionals: string[] = [];
  const named: Record<string, string> = {};
  let index = 0;
  let onlyPositional = false;

  while (index < args.length) {
    index = skipWhitespace(args, index);
    if (index >= args.length) break;

    const token = readToken(args, index, commandName);
    index = token.nextIndex;

    if (onlyPositional) {
      positionals.push(token.value);
      continue;
    }

    const doubleDashTerminator = token.raw === '--';
    const isLongFlag = !doubleDashTerminator && token.raw.startsWith('--');
    if (doubleDashTerminator) {
      onlyPositional = true;
      continue;
    }
    if (isLongFlag) {
      const { flagName, flagValue, consumed } = parseFlag(token.raw);
      index = skipWhitespace(args, index);
      if (consumed) {
        named[flagName] = flagValue;
      } else if (index < args.length && !args.slice(index).startsWith('--')) {
        const valueToken = readToken(args, index, commandName);
        named[flagName] = valueToken.value;
        index = valueToken.nextIndex;
      } else {
        named[flagName] = '';
      }
    } else {
      positionals.push(token.value);
    }
  }

  return { positionals, named };
}

interface Token {
  /** Unquoted value usable for matching/expansion. */
  readonly value: string;
  /** Verbatim substring including quotes; needed for `--` and flag detection. */
  readonly raw: string;
  readonly nextIndex: number;
}

function skipWhitespace(input: string, index: number): number {
  let next = index;
  while (next < input.length && /\s/u.test(input[next] as string)) next += 1;
  return next;
}

/** Reads one shell-like token, honoring single/double quoting. */
function readToken(input: string, start: number, commandName: string): Token {
  const startChar = input[start];
  if (startChar !== undefined && QUOTE_CHARS.has(startChar)) {
    return readQuotedToken(input, start, startChar, commandName);
  }
  let end = start;
  while (end < input.length && !/\s/u.test(input[end] as string)) end += 1;
  const raw = input.slice(start, end);
  return { value: raw, raw, nextIndex: end };
}

function readQuotedToken(input: string, start: number, quote: string, commandName: string): Token {
  let end = start + 1;
  while (end < input.length && input[end] !== quote) end += 1;
  if (end >= input.length) {
    // Unterminated quote: never echo the user's payload back, but include the
    // command name so the UI can show a useful usage hint (SPEC §13).
    throw new CommandParseError(
      `Command "${commandName}" has an unterminated quote. Usage: /${commandName} "..."`,
      commandName,
    );
  }
  const value = input.slice(start + 1, end);
  return { value, raw: input.slice(start, end + 1), nextIndex: end + 1 };
}

interface ParsedFlag {
  readonly flagName: string;
  readonly flagValue: string;
  readonly consumed: boolean;
}

function parseFlag(raw: string): ParsedFlag {
  const body = raw.slice(2);
  const equalsIndex = body.indexOf('=');
  if (equalsIndex === -1) {
    return { flagName: body, flagValue: '', consumed: false };
  }
  return {
    flagName: body.slice(0, equalsIndex),
    flagValue: body.slice(equalsIndex + 1),
    consumed: true,
  };
}

/**
 * Parses a user input string into a {@link ParsedCommandInput}.
 *
 * Only inputs whose first non-whitespace character is `/` are treated as
 * commands; everything else returns `null` so the caller can fall through to
 * normal message submission (SPEC §8). The returned command name is always
 * lowercase, but the original casing is validated first so identifiers like
 * `Bad Name!` are rejected before normalization.
 */
export function parseCommandInput(input: string): ParsedCommandInput | null {
  const start = firstNonWhitespaceIndex(input);
  if (start === -1 || input[start] !== '/') return null;

  const { name, restStart } = readCommandName(input, start + 1);
  const args = readRawArgs(input, restStart);
  const { positionals, named } = tokenizeArguments(args, name);
  return Object.freeze({ name, positionals, named, args });
}
