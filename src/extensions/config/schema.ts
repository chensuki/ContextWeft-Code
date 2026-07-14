import { z } from 'zod';
import { ExtensionConfigError } from '../errors.js';
import type { ExtensionConfig } from './types.js';

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const ENV_TEMPLATE_PATTERN = /\$\{[A-Z][A-Z0-9_]*\}/gu;
const EXACT_ENV_TEMPLATE_PATTERN = /^\$\{[A-Z][A-Z0-9_]*\}$/u;
const SENSITIVE_ENV_KEY_PATTERN = /(API_KEY|TOKEN|SECRET|PASSWORD)$/iu;
const MAX_TIMEOUT_MS = 120_000;
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const idSchema = z.string().regex(ID_PATTERN, 'must be a lowercase extension identifier');
const nonEmptyString = z.string().refine((value) => value.trim().length > 0, 'must be non-empty');
const timeoutSchema = z.number().int().positive().max(MAX_TIMEOUT_MS);
const toolFilterSchema = z.array(nonEmptyString);
const envSchema = z.record(z.string(), z.string()).superRefine(validateProcessEnvRecord);
const headerSchema = z.record(z.string(), z.string()).superRefine(validateHeaderRecord);

function noLineBreak(value: string): boolean {
  return !/[\r\n]/u.test(value);
}

function validTemplateSyntax(value: string): boolean {
  if (/\$\(|`/u.test(value)) return false;
  return !value.replace(ENV_TEMPLATE_PATTERN, '').includes('${');
}

function sensitiveHeaderName(name: string): boolean {
  const normalized = name.toLowerCase();
  return (
    normalized === 'authorization' ||
    normalized === 'proxy-authorization' ||
    normalized === 'x-api-key' ||
    /token|secret|password|api-key/iu.test(name)
  );
}

/** Iterates own enumerable entries, rejecting prototype-polluting meta keys. */
function safeOwnEntries(
  record: Record<string, string>,
  context: z.RefinementCtx,
  pathLabel: string,
): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(record)) {
    if (PROTOTYPE_KEYS.has(name)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [pathLabel],
        message: 'must not use a prototype meta key',
      });
      continue;
    }
    entries.push([name, value]);
  }
  return entries;
}

function validateHeaderRecord(headers: Record<string, string>, context: z.RefinementCtx): void {
  for (const [name, value] of safeOwnEntries(headers, context, 'headers')) {
    if (!HEADER_NAME_PATTERN.test(name)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['headers'],
        message: 'must use a valid HTTP header name',
      });
      continue;
    }
    const hasTemplate = /\$\{[A-Z][A-Z0-9_]*\}/u.test(value);
    if (!noLineBreak(value) && noLineBreak(name)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [name],
        message: 'must not contain CR or LF',
      });
    } else if (!validTemplateSyntax(value) || (sensitiveHeaderName(name) && !hasTemplate)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [name],
        message: 'has an unsafe template policy',
      });
    }
  }
}

function validateProcessEnvRecord(values: Record<string, string>, context: z.RefinementCtx): void {
  for (const [name, value] of safeOwnEntries(values, context, 'env')) {
    if (!ENV_KEY_PATTERN.test(name)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['env'],
        message: 'must use a valid environment variable name',
      });
      continue;
    }
    const sensitiveValueIsSafe =
      !SENSITIVE_ENV_KEY_PATTERN.test(name) || EXACT_ENV_TEMPLATE_PATTERN.test(value);
    if (!validTemplateSyntax(value) || !sensitiveValueIsSafe) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [name],
        message: 'has an unsafe template policy',
      });
    }
  }
}

function isLoopbackHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return true;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(hostname);
  if (match?.[1] !== '127') return false;
  return match.slice(1).every((part) => Number(part) <= 255);
}

function secureHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

const commonServerFields = {
  enabled: z.boolean(),
  allowTools: toolFilterSchema.optional(),
  denyTools: toolFilterSchema.optional(),
  connectTimeoutMs: timeoutSchema.optional(),
};

const stdioServerSchema = z
  .object({
    ...commonServerFields,
    transport: z.literal('stdio'),
    command: nonEmptyString,
    args: z.array(z.string()).optional(),
    cwd: z.string().optional(),
    env: envSchema.optional(),
  })
  .strict();

const streamableHttpServerSchema = z
  .object({
    ...commonServerFields,
    transport: z.literal('streamable-http'),
    url: z.string().refine(secureHttpUrl, 'must be a credential-free secure HTTP URL'),
    headers: headerSchema.optional(),
  })
  .strict();

const hookSchema = z
  .object({
    command: nonEmptyString,
    order: z.number().int().optional(),
    timeoutMs: timeoutSchema.optional(),
  })
  .strict();

/** Rejects record keys that are not lowercase identifiers, using a fixed path. */
function validateIdRecordKeys<T>(record: Readonly<Record<string, T>>, context: z.RefinementCtx): void {
  for (const key of Object.keys(record)) {
    if (PROTOTYPE_KEYS.has(key) || !ID_PATTERN.test(key)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: 'must use a lowercase extension identifier as a record key',
      });
    }
  }
}

const hookRecordSchema = z
  .record(z.string(), hookSchema)
  .superRefine(validateIdRecordKeys)
  .default({});

const extensionConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    allowCommandOverrides: z.array(idSchema).default([]),
    mcpServers: z
      .record(z.string(), z.discriminatedUnion('transport', [stdioServerSchema, streamableHttpServerSchema]))
      .superRefine(validateIdRecordKeys)
      .default({}),
    hooks: z
      .object({
        SessionStart: hookRecordSchema,
        SessionEnd: hookRecordSchema,
        PreToolUse: hookRecordSchema,
        PostToolUse: hookRecordSchema,
      })
      .strict()
      .default({}),
  })
  .strict();

/** Redacts path segments that could carry secrets, CR/LF, or injection payloads. */
function redactPathSegment(segment: unknown): string {
  if (typeof segment !== 'string') return '<invalid-key>';
  // Allow only conservative identifier-like or HTTP-token characters, no control chars.
  if (segment.length > 64) return '<invalid-key>';
  if (/[\r\n\0]/u.test(segment)) return '<invalid-key>';
  if (!/^[A-Za-z0-9_\-.]+$/u.test(segment)) return '<invalid-key>';
  return segment;
}

function issuePath(issue: z.ZodIssue): string {
  if (issue.path.length === 0) return '$';
  return issue.path.map(redactPathSegment).join('.');
}

function issueReason(issue: z.ZodIssue): string {
  if (issue.code === z.ZodIssueCode.unrecognized_keys) {
    return 'contains an unknown field';
  }
  // Custom issues produced by superRefine carry a static message that never
  // embeds the raw key; zod's built-in regex messages are also key-free.
  return issue.message;
}

function freezeRecursively<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value)) freezeRecursively(nested);
  return Object.freeze(value);
}

/** Parses an unknown value into a strict, deeply immutable extension configuration. */
export function parseExtensionConfig(value: unknown, source: string): ExtensionConfig {
  try {
    const result = extensionConfigSchema.safeParse(value);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new ExtensionConfigError({
        source,
        path: issue ? issuePath(issue) : '$',
        reason: issue ? issueReason(issue) : 'failed schema validation',
      });
    }
    return freezeRecursively(result.data) as ExtensionConfig;
  } catch (error) {
    if (error instanceof ExtensionConfigError) throw error;
    throw new ExtensionConfigError({ source, path: '$', reason: 'failed schema validation' });
  }
}
