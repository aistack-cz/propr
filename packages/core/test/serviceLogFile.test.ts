import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import {
    createRotatingLogFile,
    openServiceLogFile,
    serviceNameForEntry,
} from '../src/utils/serviceLogFile.js';

const roots: string[] = [];
after(() => { for (const root of roots) rmSync(root, { force: true, recursive: true }); });

function workspace(): string {
    const root = mkdtempSync(join(tmpdir(), 'propr-service-log-'));
    roots.push(root);
    return root;
}

const read = (path: string): string => readFileSync(path, 'utf8');

describe('createRotatingLogFile', () => {
    test('appends lines and creates the directory', () => {
        const file = join(workspace(), 'a', 'b', 'x.log');
        const writer = createRotatingLogFile(file);
        writer.write('one\n');
        writer.write('two\n');
        assert.equal(read(file), 'one\ntwo\n');
    });

    test('keeps the file and its directory owner-only', () => {
        const file = join(workspace(), 'services', 'x.log');
        createRotatingLogFile(file).write('one\n');
        assert.equal(statSync(file).mode & 0o777, 0o600);
        assert.equal(statSync(join(file, '..')).mode & 0o777, 0o700);
    });

    test('rotates before the line that would exceed the limit', () => {
        const file = join(workspace(), 'x.log');
        const writer = createRotatingLogFile(file, { maxBytes: 10, maxFiles: 2 });
        writer.write('12345\n');
        writer.write('12345\n');
        assert.equal(read(file), '12345\n');
        assert.equal(read(`${file}.1`), '12345\n');
    });

    test('keeps at most maxFiles rotated files', () => {
        const file = join(workspace(), 'x.log');
        const writer = createRotatingLogFile(file, { maxBytes: 4, maxFiles: 2 });
        for (const line of ['1111\n', '2222\n', '3333\n', '4444\n']) writer.write(line);
        assert.equal(read(file), '4444\n');
        assert.equal(read(`${file}.1`), '3333\n');
        assert.equal(read(`${file}.2`), '2222\n');
        assert.equal(existsSync(`${file}.3`), false);
    });

    test('writes an oversized line whole without looping', () => {
        const file = join(workspace(), 'x.log');
        const writer = createRotatingLogFile(file, { maxBytes: 4 });
        writer.write('0123456789\n');
        assert.equal(read(file), '0123456789\n');
        assert.equal(existsSync(`${file}.1`), false);
        writer.write('z\n');
        assert.equal(read(`${file}.1`), '0123456789\n');
        assert.equal(read(file), 'z\n');
    });

    test('resumes the size of an existing file', () => {
        const file = join(workspace(), 'x.log');
        writeFileSync(file, '12345678\n');
        const writer = createRotatingLogFile(file, { maxBytes: 10 });
        writer.write('abc\n');
        assert.equal(read(`${file}.1`), '12345678\n');
        assert.equal(read(file), 'abc\n');
    });

    test('reopens the file after it is deleted', async () => {
        const root = workspace();
        const file = join(root, 'services', 'x.log');
        let errors = 0;
        const writer = createRotatingLogFile(file, { maxBytes: 1000, reopenCheckMs: 0 }, () => { errors += 1; });
        writer.write('before\n');
        rmSync(join(root, 'services'), { force: true, recursive: true });
        await sleep(5);
        writer.write('after\n');
        assert.equal(errors, 0);
        assert.equal(read(file), 'after\n');
    });

    test('reports an error once and retries after the wait', async () => {
        const root = workspace();
        writeFileSync(join(root, 'blocked'), '');
        let errors = 0;
        const file = join(root, 'blocked', 'x.log');
        const writer = createRotatingLogFile(file, { retryMs: 20 }, () => { errors += 1; });
        assert.doesNotThrow(() => {
            writer.write('one\n');
            writer.write('two\n');
        });
        assert.equal(errors, 1);
        await sleep(30);
        writer.write('three\n');
        assert.equal(errors, 1, 'a continuing failure is reported once');
        rmSync(join(root, 'blocked'));
        await sleep(30);
        writer.write('four\n');
        assert.equal(read(file), 'four\n');
    });

    test('shares one file with another writer without failing', () => {
        const file = join(workspace(), 'x.log');
        let errors = 0;
        const limits = { maxBytes: 12, maxFiles: 3, reopenCheckMs: 0 };
        const first = createRotatingLogFile(file, limits, () => { errors += 1; });
        const second = createRotatingLogFile(file, limits, () => { errors += 1; });
        for (let index = 0; index < 20; index += 1) {
            first.write(`a${index % 10}\n`);
            second.write(`b${index % 10}\n`);
        }
        assert.equal(errors, 0);
        for (const path of [file, `${file}.1`, `${file}.2`, `${file}.3`]) {
            assert.ok(Buffer.byteLength(read(path)) <= 12, `${path} exceeds the limit`);
        }
        assert.equal(existsSync(`${file}.4`), false);
    });
});

describe('serviceNameForEntry', () => {
    test('maps entry scripts', () => {
        assert.equal(serviceNameForEntry('/usr/src/app/dist/src/daemon.js'), 'daemon');
        assert.equal(serviceNameForEntry('/usr/src/app/dist/src/worker.js'), 'worker');
        assert.equal(serviceNameForEntry('/usr/src/app/dist/packages/api/server.js'), 'api');
        assert.equal(serviceNameForEntry('/usr/src/app/dist/src/indexing_worker.js'), 'indexing-worker');
        assert.equal(serviceNameForEntry('/usr/src/app/dist/src/allInOne.js'), 'all-in-one');
        assert.equal(serviceNameForEntry('src/worker.ts'), 'worker');
        assert.equal(serviceNameForEntry('/usr/src/app/dist/src/migrate.js'), null);
        assert.equal(serviceNameForEntry(undefined), null);
    });
});

describe('openServiceLogFile', () => {
    test('honours the gates', () => {
        const cwd = workspace();
        const production = { NODE_ENV: 'production' };
        assert.equal(openServiceLogFile({ NODE_ENV: 'development' }, 'worker.js', cwd), null);
        assert.equal(openServiceLogFile({ ...production, PROPR_SERVICE_LOGS: '0' }, 'worker.js', cwd), null);
        assert.equal(openServiceLogFile({ ...production, NODE_TEST_CONTEXT: 'child-v8' }, 'worker.js', cwd), null);
        assert.equal(openServiceLogFile(production, 'migrate.js', cwd), null);
        const writer = openServiceLogFile(production, 'worker.js', cwd);
        assert.notEqual(writer, null);
        writer?.write('hello\n');
        assert.equal(read(join(cwd, 'logs', 'services', 'worker.log')), 'hello\n');
    });

    test('uses PROPR_SERVICE_LOGS_DIR when it is set', () => {
        const cwd = workspace();
        const directory = join(workspace(), 'elsewhere');
        openServiceLogFile({ NODE_ENV: 'production', PROPR_SERVICE_LOGS_DIR: directory }, 'server.js', cwd)?.write('hello\n');
        assert.equal(read(join(directory, 'api.log')), 'hello\n');
        assert.equal(existsSync(join(cwd, 'logs')), false);
    });

        test('writes no file from a worker thread', () => {
        // A worker thread inherits the process's argv, so without this gate it
        // would open a second writer on its service's file.
        assert.equal(openServiceLogFile({ NODE_ENV: 'production' }, 'server.js', workspace(), false), null);
    });
});
