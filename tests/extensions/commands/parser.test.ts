import { describe, expect, it } from 'vitest';
import { CommandParseError } from '../../../src/extensions/commands/parser.js';
import { parseCommandInput } from '../../../src/extensions/commands/parser.js';
import { expandTemplate } from '../../../src/extensions/commands/template.js';

describe('parseCommandInput', () => {
  it('returns null when the first non-whitespace character is not a slash', () => {
    expect(parseCommandInput('  normal question')).toBeNull();
    expect(parseCommandInput('')).toBeNull();
    expect(parseCommandInput('   ')).toBeNull();
  });

  it('parses a bare command name with no arguments', () => {
    expect(parseCommandInput('/help')).toEqual({
      name: 'help',
      positionals: [],
      named: {},
      args: '',
    });
  });

  it('treats only the first token after the slash as the command name', () => {
    expect(parseCommandInput('/clear extra tokens')).toEqual({
      name: 'clear',
      positionals: ['extra', 'tokens'],
      named: {},
      args: 'extra tokens',
    });
  });

  it.each([
    ['/review src/a.ts --focus security', ['src/a.ts'], { focus: 'security' }, 'src/a.ts --focus security'],
    ['/review "src/a b.ts" --focus=types', ['src/a b.ts'], { focus: 'types' }, '"src/a b.ts" --focus=types'],
    ['/review -- --literal', ['--literal'], {}, '-- --literal'],
    ['/review first second --flag value --other=val', ['first', 'second'], { flag: 'value', other: 'val' }, 'first second --flag value --other=val'],
  ])('parses %s', (input, positionals, named, args) => {
    expect(parseCommandInput(input)).toMatchObject({ name: 'review', positionals, named, args });
  });

  it('supports single and double quoted positional arguments', () => {
    expect(parseCommandInput('/review "a b" \'c d\'')).toEqual({
      name: 'review',
      positionals: ['a b', 'c d'],
      named: {},
      args: '"a b" \'c d\'',
    });
  });

  it('preserves the raw argument text verbatim', () => {
    expect(parseCommandInput('/review  a   b')?.args).toBe('a   b');
  });

  it('keeps positional tokens after a double-dash as positional', () => {
    const parsed = parseCommandInput('/review first --flag=val -- --literal --other');
    expect(parsed?.positionals).toEqual(['first', '--literal', '--other']);
    expect(parsed?.named).toEqual({ flag: 'val' });
  });

  it('rejects an unterminated double quote without leaking the rest of the input', () => {
    const secret = 'leak-fixture-secret';
    let thrown: unknown;
    try {
      parseCommandInput(`/review "src/${secret}`);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CommandParseError);
    expect(String(thrown)).toContain('review');
    expect(String(thrown)).not.toContain(secret);
  });

  it('rejects an unterminated single quote', () => {
    expect(() => parseCommandInput(`/review 'unterminated`)).toThrow(CommandParseError);
  });

  it('rejects an invalid command name before lowercasing', () => {
    let thrown: unknown;
    try {
      parseCommandInput('/Bad!Name');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CommandParseError);
    expect(String(thrown)).toContain('Bad');
  });

  it('normalizes a valid mixed-case command name to lowercase', () => {
    expect(parseCommandInput('/Help')?.name).toBe('help');
  });

  it('reports only command name and usage in a parse error', () => {
    let thrown: unknown;
    try {
      parseCommandInput('/review --focus value "open');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CommandParseError);
    const message = String(thrown);
    expect(message).toContain('review');
    expect(message).not.toContain('focus');
    expect(message).not.toContain('open');
  });
});

describe('expandTemplate', () => {
  it('substitutes positional, named, and args variables', () => {
    const result = expandTemplate(
      'Review {{1}} with focus {{focus}}. Args: {{args}}.',
      { positionals: ['src/a.ts'], named: { focus: 'security' }, args: 'src/a.ts --focus security' },
    );
    expect(result).toBe('Review src/a.ts with focus security. Args: src/a.ts --focus security.');
  });

  it('supports numeric positional references', () => {
    const result = expandTemplate('{{1}} {{2}}', { positionals: ['one', 'two'], named: {}, args: 'one two' });
    expect(result).toBe('one two');
  });

  it('throws a CommandParseError for a missing positional variable', () => {
    expect(() =>
      expandTemplate('{{3}}', { positionals: ['only'], named: {}, args: 'only' }),
    ).toThrow(CommandParseError);
  });

  it('throws a CommandParseError for a missing named variable', () => {
    expect(() =>
      expandTemplate('{{missing}}', { positionals: [], named: {}, args: '' }),
    ).toThrow(CommandParseError);
  });

  it('rejects malformed template syntax without echoing the body', () => {
    const secret = 'body-secret-fixture';
    let thrown: unknown;
    try {
      expandTemplate(`{{ ${secret} }}`, { positionals: [], named: {}, args: '' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CommandParseError);
    expect(String(thrown)).not.toContain(secret);
  });

  it('does not evaluate dynamic constructs', () => {
    // Assemble via concatenation so the linter does not mistake the literal
    // for an unexpanded template string we intended to use.
    const dollarExpression = '$' + '{process.env.X}';
    const result = expandTemplate(`text ${dollarExpression} more`, {
      positionals: [],
      named: {},
      args: '',
    });
    expect(result).toBe(`text ${dollarExpression} more`);
  });
});
