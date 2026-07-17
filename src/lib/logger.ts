export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

export interface LoggerOptions {
  level?: LogLevel;
  write?: (line: string) => void;
}

const LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SECRET_KEY_PATTERN = /(api[_-]?key|token|secret|password|authorization)/i;

function redactString(value: string): string {
  return (
    value
      .replace(/Authorization:\s*(?:Bearer\s+)?[^\s]+/gi, 'Authorization: [REDACTED]')
      .replace(/((?:Set-)?Cookie:\s*)[^\r\n]*/gi, '$1[REDACTED]')
      .replace(/(https?:\/\/)[^/\s:@]+:[^@\s/]+@/gi, '$1[REDACTED]@')
      .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
      // Redact sensitive values embedded in JSON-like strings, e.g.
      // {"token":"value"} or {'apiKey':'value'} (EVAL-007).
      .replace(
        /((["'])(?:api[_-]?key|token|secret|password|authorization)\2\s*:\s*)(["'])[^"']*\3/gi,
        '$1$3[REDACTED]$3',
      )
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns a recursively copied value with credentials replaced by placeholders. */
export function redactSensitive(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactString(value);
  }
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) };
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactSensitive(entry));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        SECRET_KEY_PATTERN.test(key) ? '[REDACTED]' : redactSensitive(entry),
      ]),
    );
  }
  return value;
}

function defaultWrite(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** Creates a leveled JSON-lines logger that always applies credential redaction. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const threshold = options.level ?? 'info';
  const write = options.write ?? defaultWrite;

  const emit = (level: LogLevel, message: string, data?: unknown): void => {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[threshold]) {
      return;
    }
    const record = {
      timestamp: new Date().toISOString(),
      level,
      message: redactString(message),
      ...(data === undefined ? {} : { data: redactSensitive(data) }),
    };
    write(JSON.stringify(record));
  };

  return {
    debug: (message, data) => emit('debug', message, data),
    info: (message, data) => emit('info', message, data),
    warn: (message, data) => emit('warn', message, data),
    error: (message, data) => emit('error', message, data),
  };
}
