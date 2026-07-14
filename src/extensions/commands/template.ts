import { CommandParseError } from './parser.js';
import type { CommandArgumentValues } from './types.js';

/**
 * Matches `{{name}}` template variables. The inner expression is split later so
 * that we can validate it without ever echoing it back in an error message.
 */
const TEMPLATE_PATTERN = /\{\{([^}]*)\}\}/gu;

/**
 * Maximum number of positional arguments the expander will resolve explicitly.
 * Realistic command usage never needs hundreds of positionals; this also keeps
 * pathological templates bounded.
 */
const MAX_POSITIONAL_INDEX = 1024;

function isDigits(value: string): boolean {
  return value.length > 0 && /^\d+$/u.test(value);
}

/** Resolves one template expression against the supplied argument values. */
function resolveExpression(expression: string, args: CommandArgumentValues): string | undefined {
  const trimmed = expression.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed === 'args') return args.args;
  if (isDigits(trimmed)) {
    const index = Number(trimmed);
    if (index < 1 || index > MAX_POSITIONAL_INDEX) return undefined;
    // noUncheckedIndexedAccess: defend against holes explicitly.
    return index <= args.positionals.length ? (args.positionals[index - 1] ?? undefined) : undefined;
  }
  return Object.hasOwn(args.named, trimmed) ? (args.named[trimmed] as string) : undefined;
}

/**
 * Expands `{{1}}`, `{{name}}`, and `{{args}}` placeholders inside `body`.
 *
 * The expander is purely string-based: it performs no `eval`, no shell
 * invocation and no dynamic import, so a Markdown Command cannot execute code
 * (SPEC §8.4 security requirement). A missing variable throws a
 * {@link CommandParseError} so the router never submits a half-expanded body.
 * The thrown message omits both the raw variable name and the body so that
 * templated secrets stay out of error surfaces.
 */
export function expandTemplate(body: string, args: CommandArgumentValues): string {
  return body.replace(TEMPLATE_PATTERN, (_fullMatch, inner: unknown) => {
    if (typeof inner !== 'string') {
      throw new CommandParseError('Invalid command template variable');
    }
    const resolved = resolveExpression(inner, args);
    if (resolved === undefined) {
      throw new CommandParseError('Command template is missing a variable; check the command usage');
    }
    return resolved;
  });
}
