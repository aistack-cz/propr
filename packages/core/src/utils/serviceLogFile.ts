import fs from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

/**
 * Service logs are also written to `logs/services/<service>.log` so they
 * survive container recreation: the `logs` directory is a host mount in every
 * app container. Each file is capped and rotated so disk use stays bounded.
 */
export const SERVICE_LOG_MAX_BYTES = 20 * 1024 * 1024;
export const SERVICE_LOG_MAX_FILES = 5;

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
    process.stderr.write('service log file unavailable; logging to stdout only\n');
}

/**
 * Appends lines synchronously to `filePath`. Before a line that would take a
 * non-empty file past `maxBytes`, the file becomes `.1`, `.1` becomes `.2` and
 * so on; the file past `maxFiles` is dropped. Any error disables the writer for
 * the rest of the process after one `onError` call; `write` never throws.
 */
export function createRotatingLogFile(
    filePath: string,
    limits: { maxBytes?: number; maxFiles?: number } = {},
    onError: (error: unknown) => void = reportFailure,
): LogLineWriter {
    const maxBytes = limits.maxBytes ?? SERVICE_LOG_MAX_BYTES;
    const maxFiles = limits.maxFiles ?? SERVICE_LOG_MAX_FILES;
    let fd: number | null = null;
    let size = 0;
    let disabled = false;

    const open = (): number => {
        const opened = fs.openSync(filePath, 'a');
        fd = opened;
        size = fs.fstatSync(opened).size;
        return opened;
    };
    const close = (): void => {
        if (fd === null) return;
        const current = fd;
        fd = null;
        try { fs.closeSync(current); } catch { /* already unusable */ }
    };
    const rotate = (): number => {
        close();
        fs.rmSync(`${filePath}.${maxFiles}`, { force: true });
        for (let index = maxFiles - 1; index >= 1; index -= 1) {
            const from = `${filePath}.${index}`;
            if (fs.existsSync(from)) fs.renameSync(from, `${filePath}.${index + 1}`);
        }
        fs.renameSync(filePath, `${filePath}.1`);
        return open();
    };

    return {
        write(line: string): void {
            if (disabled) return;
            try {
                let target = fd;
                if (target === null) {
                    fs.mkdirSync(dirname(filePath), { recursive: true });
                    target = open();
                }
                if (size > 0 && size + Buffer.byteLength(line) > maxBytes) target = rotate();
                size += fs.writeSync(target, line);
            } catch (error) {
                disabled = true;
                close();
                onError(error);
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
 * outside production, under the node test runner, with PROPR_SERVICE_LOGS=0, or
 * when the entry script is not a long-running service (CLI, migrations, scripts).
 */
export function openServiceLogFile(
    env: NodeJS.ProcessEnv,
    entry: string | undefined,
    cwd: string,
): LogLineWriter | null {
    if (env.NODE_ENV !== 'production') return null;
    if (env.NODE_TEST_CONTEXT !== undefined) return null;
    if (env.PROPR_SERVICE_LOGS === '0') return null;
    const service = serviceNameForEntry(entry);
    if (!service) return null;
    return createRotatingLogFile(join(cwd, 'logs', 'services', `${service}.log`));
}
