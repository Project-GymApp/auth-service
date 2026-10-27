import { currentContext } from './correlation';

/**
 * Structured logging carrying tenant and correlation id on every line
 * (FR-091), with request bodies never logged.
 *
 * Secret material lives only in the redacting types (sensitive.ts), so this
 * logger cannot leak one even if handed it. It also drops any field not on the
 * list below: belt and braces, because a logger is the likeliest route for a
 * password or capability to escape.
 */
export interface LogContext {
  readonly tenantId?: string;
  readonly outcome?: string;
  readonly failureClass?: string;
  readonly detail?: string;
  readonly eventType?: string;
  readonly attempt?: number;
}

/** Anything not on this list is dropped rather than trusted. */
const ALLOWED: ReadonlyArray<keyof LogContext> = [
  'tenantId',
  'outcome',
  'failureClass',
  'detail',
  'eventType',
  'attempt',
];

export class Logger {
  constructor(private readonly scope: string) {}

  info(message: string, context: LogContext = {}): void {
    this.emit('info', message, context);
  }

  warn(message: string, context: LogContext = {}): void {
    this.emit('warn', message, context);
  }

  error(message: string, context: LogContext = {}): void {
    this.emit('error', message, context);
  }

  private emit(level: string, message: string, context: LogContext): void {
    const ctx = currentContext();
    const safe: Record<string, unknown> = {
      tenantId: ctx?.tenantId,
      correlationId: ctx?.traceId,
    };
    for (const key of ALLOWED) {
      const value = context[key];
      if (value !== undefined) safe[key] = value;
    }
    const line = JSON.stringify({
      level,
      scope: this.scope,
      message,
      ...safe,
      at: new Date().toISOString(),
    });
    if (level === 'error') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
  }
}

/** Error codes are safe to log; messages may interpolate connection details. */
export function errorCode(err: unknown): string {
  return (err as { code?: string })?.code ?? (err as Error)?.name ?? 'unknown';
}
