import { captureApplicationRecord } from '../diagnostics/managedLogRuntime.js';
import { diagnosticCredentials, redactRecord } from '../diagnostics/redaction.js';
import { pino, DestinationStream, Logger, LoggerOptions } from 'pino';
import { v4 as uuidv4 } from 'uuid';
import { redactVisualPreviewValue } from '../services/visualPreviewPaths.js';
import { openServiceLogFile } from './serviceLogFile.js';

const logLevel: string = process.env.LOG_LEVEL ?? 'info';

// node:test gives the child process's stdout to a v8 deserializer, while pino
// writes from its own transport worker thread. A log line that lands inside a
// half-written report frame leaves the runner unable to deserialize it and the
// whole file fails with an uncaught "Unable to deserialize cloned data". Under
// the runner (NODE_TEST_CONTEXT is set only there) every log therefore goes to
// stderr, which the runner forwards verbatim.
const logFileDescriptor: 1 | 2 = process.env.NODE_TEST_CONTEXT === undefined ? 1 : 2;

const baseOptions: LoggerOptions = {
    hooks: {
        streamWrite: line => {
            const redacted = /(?:\.propr|propr-previews)/i.test(line)
                ? JSON.stringify(redactVisualPreviewValue(JSON.parse(line))) + '\n'
                : line;
            captureApplicationRecord(redacted);
            return redacted;
        },
    },
    level: logLevel,
};

/**
 * stdout, plus the service's own log file when this process is a long-running
 * service (see serviceLogFile.ts), so its logs outlive the container. A plain
 * tee rather than pino.multistream, whose per-stream level would drop debug.
 */
function productionDestination(): DestinationStream | undefined {
    const serviceLog = openServiceLogFile(process.env, process.argv[1], process.cwd());
    if (!serviceLog) return undefined;
    const stdout = pino.destination(1);
    return {
        write(line: string): void {
            stdout.write(line);
            serviceLog.write(redactServiceLogLine(line));
        },
    };
}

/**
 * The line as the service log file keeps it: credentials redacted as in the
 * managed diagnostics spool. A line that cannot be redacted is replaced by a
 * marker instead of being written as it is.
 */
export function redactServiceLogLine(line: string): string {
    return redactRecord(line, 'jsonl', diagnosticCredentials())
        ?? JSON.stringify({ time: Date.now(), msg: '[log line withheld: could not be redacted]' }) + '\n';
}

const baseLogger: Logger = process.env.NODE_ENV !== 'production'
    ? pino({
        ...baseOptions,
        transport: {
            target: 'pino-pretty',
            options: {
                colorize: true,
                translateTime: 'SYS:standard',
                ignore: 'pid,hostname',
                destination: logFileDescriptor,
            },
        },
    })
    : logFileDescriptor === 1
        ? pino(baseOptions, productionDestination())
        : pino(baseOptions, pino.destination(logFileDescriptor));

/**
 * Creates a child logger with correlation ID
 * @param correlationId - Correlation ID to include in all log messages
 * @param additionalContext - Additional context to include
 * @returns Child logger instance
 */
function createCorrelatedLogger(correlationId: string, additionalContext: Record<string, unknown> = {}): Logger {
    return baseLogger.child({
        correlationId,
        ...additionalContext
    });
}

/**
 * Generates a new correlation ID
 * @returns UUID-based correlation ID
 */
function generateCorrelationId(): string {
    return uuidv4();
}

type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

interface EnhancedLogger {
    trace: Logger['trace'];
    debug: Logger['debug'];
    info: Logger['info'];
    warn: Logger['warn'];
    error: Logger['error'];
    fatal: Logger['fatal'];
    createCorrelatedLogger: typeof createCorrelatedLogger;
    generateCorrelationId: typeof generateCorrelationId;
    withCorrelation: (correlationId: string, additionalContext?: Record<string, unknown>) => Logger;
    logWithContext: (level: LogLevel, messageOrObj: unknown, ...args: unknown[]) => void;
}

/**
 * Enhanced logger with correlation ID support
 */
const logger: EnhancedLogger = {
    trace: baseLogger.trace.bind(baseLogger),
    debug: baseLogger.debug.bind(baseLogger),
    info: baseLogger.info.bind(baseLogger),
    warn: baseLogger.warn.bind(baseLogger),
    error: baseLogger.error.bind(baseLogger),
    fatal: baseLogger.fatal.bind(baseLogger),

    createCorrelatedLogger,
    generateCorrelationId,

    withCorrelation(correlationId: string, additionalContext: Record<string, unknown> = {}): Logger {
        return createCorrelatedLogger(correlationId, additionalContext);
    },

    logWithContext(level: LogLevel, messageOrObj: unknown, ...args: unknown[]): void {
        if (typeof messageOrObj === 'object' && messageOrObj !== null && 'correlationId' in messageOrObj) {
            const { correlationId, ...rest } = messageOrObj as { correlationId: string; [key: string]: unknown };
            const correlatedLogger = createCorrelatedLogger(correlationId);
            (correlatedLogger[level] as (...args: unknown[]) => void)(rest, ...args);
        } else {
            (baseLogger[level] as (...args: unknown[]) => void)(messageOrObj, ...args);
        }
    }
};

export { generateCorrelationId, createCorrelatedLogger };
export type { EnhancedLogger };
export default logger;
