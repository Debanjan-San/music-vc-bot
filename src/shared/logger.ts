export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SECRET_KEY_PATTERN = /(cookie|token|secret|password|authorization|api[-_]?key|private[-_]?key)/i;

export interface Logger {
  readonly level: LogLevel;
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

/** Replaces secret-looking fields so cookies and tokens never reach the logs. */
export function redactFields(
  fields: Record<string, unknown>,
  seen: WeakSet<object> = new WeakSet()
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      out[key] = '[redacted]';
      continue;
    }
    if (value !== null && typeof value === 'object') {
      if (seen.has(value)) {
        out[key] = '[circular]';
        continue;
      }
      seen.add(value);
      if (Array.isArray(value)) {
        out[key] = value.map((item) =>
          item !== null && typeof item === 'object'
            ? redactFields({ item: item as Record<string, unknown> }, seen).item
            : item
        );
      } else {
        out[key] = redactFields(value as Record<string, unknown>, seen);
      }
      continue;
    }
    out[key] = value;
  }
  return out;
}

export function createLogger(
  level: LogLevel,
  bindings: Record<string, unknown> = {}
): Logger {
  const threshold = LEVEL_WEIGHT[level];

  const write = (
    entryLevel: Exclude<LogLevel, 'silent'>,
    message: string,
    fields?: Record<string, unknown>
  ): void => {
    if (LEVEL_WEIGHT[entryLevel] < threshold) return;
    const payload = {
      level: entryLevel,
      time: new Date().toISOString(),
      ...bindings,
      ...(fields ? redactFields(fields) : {}),
      msg: message,
    };
    const line = JSON.stringify(payload);
    if (entryLevel === 'error' || entryLevel === 'warn') {
      process.stderr.write(`${line}\n`);
    } else {
      process.stdout.write(`${line}\n`);
    }
  };

  return {
    level,
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
    child: (extra) => createLogger(level, { ...bindings, ...extra }),
  };
}

export function parseLogLevel(value: string | undefined): LogLevel {
  switch (value) {
    case 'debug':
    case 'info':
    case 'warn':
    case 'error':
    case 'silent':
      return value;
    default:
      return 'info';
  }
}
