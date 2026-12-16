import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';

const here = resolve(fileURLToPath(import.meta.url), '..');
const tsx = resolve(here, '../../../node_modules/.bin/tsx');
const loggerModule = resolve(here, '../src/utils/logger.ts');
const workspaces: string[] = [];

after(() => { for (const root of workspaces) rmSync(root, { force: true, recursive: true }); });

// Runs the logger as a production service would: a fresh process whose entry
// script name identifies the service and whose cwd holds the logs directory.
function runService(entryName: string, extraEnv: Record<string, string> = {}): { cwd: string; stdout: string } {
    const cwd = mkdtempSync(join(tmpdir(), 'propr-service-log-run-'));
    workspaces.push(cwd);
    const script = join(cwd, entryName);
    writeFileSync(script, [
        `import logger from ${JSON.stringify(loggerModule)};`,
        'logger.debug("persist probe debug");',
        'logger.info("persist probe info");',
        'logger.info({ password: "hunter2-secret-value" }, "persist probe secret");',
        '',
    ].join('\n'));
    const environment: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production', LOG_LEVEL: 'debug', ...extraEnv };
    delete environment.NODE_TEST_CONTEXT;
    delete environment.PROPR_SERVICE_LOGS;
    Object.assign(environment, extraEnv);
    const result = spawnSync(tsx, [script], { cwd, encoding: 'utf8', env: environment, timeout: 60_000 });
    assert.equal(result.status, 0, `service probe failed: ${result.stderr}`);
    return { cwd, stdout: result.stdout };
}

describe('service log persistence', () => {
    test("writes a known service's logs to logs/services and stdout", () => {
        const { cwd, stdout } = runService('worker.ts');
        assert.match(stdout, /persist probe debug/u);
        assert.match(stdout, /persist probe info/u);
        const file = join(cwd, 'logs', 'services', 'worker.log');
        assert.ok(existsSync(file), 'worker.log was not written');
        const content = readFileSync(file, 'utf8');
        assert.match(content, /persist probe debug/u);
        assert.match(content, /persist probe info/u);
        assert.match(content, /persist probe secret/u);
        assert.doesNotMatch(content, /hunter2-secret-value/u);
    });

    test('writes no file for an unknown entry', () => {
        const { cwd, stdout } = runService('probe.ts');
        assert.match(stdout, /persist probe info/u);
        assert.equal(existsSync(join(cwd, 'logs', 'services')), false);
    });

    test('writes no file when PROPR_SERVICE_LOGS=0', () => {
        const { cwd } = runService('worker.ts', { PROPR_SERVICE_LOGS: '0' });
        assert.equal(existsSync(join(cwd, 'logs', 'services')), false);
    });
});
