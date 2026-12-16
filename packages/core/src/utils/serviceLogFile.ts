import fs from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { isMainThread } from 'node:worker_threads';

/**
 * Service logs are also written to `logs/services/<service>.log` so they
 * survive container recreation: the `logs` directory is a host mount in every
 * app container. Each file is capped and rotated so disk use stays bounded.
 */
export const SERVICE_LOG_MAX_BYTES = 20 * 1024 * 1024;
export const SERVICE_LOG_MAX_FILES = 5;
/** How often the writer checks that its path still names the open file. */
const REOPEN_CHECK_MS = 1000;
/** How long the writer waits after an error before it tries the file again. */
const RETRY_MS = 30_000;

export interface LogLineWriter {
    write(line: string): void;
}

/** Entry scripts of the long-running services, by basename without extension. */
const SERVICE_ENTRIES: Readonly<Record<string, string>> = {
    daemon: 'daemon',
    worker: 'worker',
    server: 'api',
    indexing_worker: 'indexing-worker',
    allInOne: 'all-in-one',
};

function reportFailure(): void {
    // No error text: it may carry paths or record contents.
    process.stderr.write('service log file unavailable; logging to stdout only until it can be written again\n');
}

/**
 * Appends lines synchronously to `filePath`. Before a line that would take a
 * non-empty file past `maxBytes`, the file becomes `.1`, `.1` becomes `.2` and
 * so on; the file past `maxFiles` is dropped. At most every `reopenCheckMs` it
 * reopens the path if the file was deleted or replaced, so clearing a log by
 * hand does not send later lines to a deleted file. The same check refreshes
 * the size, since another process (a second replica, or the old container
 * during an upgrade) may append to and rotate the same file. After an error
 * the writer drops lines for `retryMs` and then tries again; `onError` is
 * called once per run of failures. `write` never throws.
 */
export function createRotatingLogFile(
    filePath: string,
    limits: { maxBytes?: number; maxFiles?: number; reopenCheckMs?: number; retryMs?: number } = {},
    onError: (error: unknown) => void = reportFailure,
): LogLineWriter {
    const maxBytes = limits.maxBytes ?? SERVICE_LOG_MAX_BYTES;
    const maxFiles = limits.maxFiles ?? SERVICE_LOG_MAX_FILES;
    const reopenCheckMs = limits.reopenCheckMs ?? REOPEN_CHECK_MS;
    const retryMs = limits.retryMs ?? RETRY_MS;
    let fd: number | null = null;
    let checkedAt = 0;
    let size = 0;
    let retryAt = 0;
    let failing = false;

    const open = (): number => {
        // Owner-only: lines can carry task details that stdout's container log
        // keeps root-only on the host, but this directory is a host mount.
        fs.mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
        const opened = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
        fd = opened;
        fs.fchmodSync(opened, 0o600);
        size = fs.fstatSync(opened).size;
        return opened;
    };
    const close = (): void => {
        if (fd === null) return;
        const current = fd;
        fd = null;
        try { fs.closeSync(current); } catch { /* already unusable */ }
    };
    /** The open file's size, or null when the path no longer names it (deleted or replaced). */
    const currentSize = (current: number): number | null => {
        try {
            const open = fs.fstatSync(current);
            return fs.statSync(filePath).ino === open.ino ? open.size : null;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
        }
    };
    /** Another writer may have moved `from` already; that is not an error. */
    const renameIfPresent = (from: string, to: string): void => {
        try {
            fs.renameSync(from, to);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    };
    const rotate = (): number => {
        close();
        fs.rmSync(`${filePath}.${maxFiles}`, { force: true });
        for (let index = maxFiles - 1; index >= 1; index -= 1) {
            renameIfPresent(`${filePath}.${index}`, `${filePath}.${index + 1}`);
        }
        renameIfPresent(filePath, `${filePath}.1`);
        return open();
    };

    return {
        write(line: string): void {
            const now = Date.now();
            if (now < retryAt) return;
            try {
                let target = fd;
                if (target !== null && now - checkedAt >= reopenCheckMs) {
                    checkedAt = now;
                    const shared = currentSize(target);
                    if (shared === null) {
                        close();
                        target = null;
                    } else {
                        size = shared;
                    }
                }
                if (target === null) target = open();
                if (size > 0 && size + Buffer.byteLength(line) > maxBytes) target = rotate();
                size += fs.writeSync(target, line);
                failing = false;
            } catch (error) {
                close();
                retryAt = now + retryMs;
                if (!failing) {
                    failing = true;
                    onError(error);
                }
            }
        },
    };
}

/** The service a process runs, from its entry script; null for anything else. */
export function serviceNameForEntry(entry: string | undefined): string | null {
    if (!entry) return null;
    const name = basename(entry, extname(entry));
    return Object.hasOwn(SERVICE_ENTRIES, name) ? SERVICE_ENTRIES[name] : null;
}

/**
 * The service log file for this process, or null when it should not write one:
 * outside production, under the node test runner, with PROPR_SERVICE_LOGS=0,
 * in a worker thread (it inherits the entry script, and a second writer on the
 * same file would lose lines when either rotates), or when the entry script is
 * not a long-running service (CLI, migrations, scripts).
 */
export function openServiceLogFile(
    env: NodeJS.ProcessEnv,
    entry: string | undefined,
    cwd: string,
    mainThread: boolean = isMainThread,
): LogLineWriter | null {
    if (!mainThread) return null;
    if (env.NODE_ENV !== 'production') return null;
    if (env.NODE_TEST_CONTEXT !== undefined) return null;
    if (env.PROPR_SERVICE_LOGS === '0') return null;
    const service = serviceNameForEntry(entry);
    if (!service) return null;
    // A service that does not run from the app root (the source compose api
    // runs in packages/api) names the directory with PROPR_SERVICE_LOGS_DIR.
    const directory = env.PROPR_SERVICE_LOGS_DIR || join(cwd, 'logs', 'services');
    return createRotatingLogFile(join(directory, `${service}.log`));
}
