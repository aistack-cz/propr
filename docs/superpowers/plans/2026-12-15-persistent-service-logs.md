# Persistent Service Logs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The long-running services also write their pino logs to a size-capped, rotating file in the already-mounted `logs/` directory, so the logs survive container recreation.

**Architecture:** A new module `packages/core/src/utils/serviceLogFile.ts` holds a synchronous size-rotating file writer and the entry-script → service-name mapping. `packages/core/src/utils/logger.ts` builds the production logger on a small tee stream (stdout + that file) when the module returns a writer. No launcher or compose change.

**Tech Stack:** TypeScript (ESM), pino 9, `node:fs` sync APIs, `node:test` + `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-15-persistent-service-logs-design.md`

## Global Constraints

- No new npm dependency.
- Rotation limit: 20 MB (`20 * 1024 * 1024` bytes) per file, 5 rotated files (`.log.1` … `.log.5`); constants, not settings.
- File location: `<cwd>/logs/services/<service>.log`.
- Entry → service: `daemon`→`daemon`, `worker`→`worker`, `server`→`api`, `indexing_worker`→`indexing-worker`, `allInOne`→`all-in-one`; anything else → no file.
- File output only when `NODE_ENV === 'production'`, `NODE_TEST_CONTEXT` is unset, and `PROPR_SERVICE_LOGS !== '0'`.
- Any file error disables the file for the rest of the process after one stderr line; stdout logging is never affected and nothing throws.
- Code, comments, tests, docs and commits must not mention any company, client, host machine or internal path.
- Commit subjects: short imperative sentence, no prefix (repo style), ending with the `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer.

## Review Focus

- A single line larger than the limit: written whole into a fresh file, no rotation loop. Test in Task 1.
- Existing file already at or over the limit when a new container starts: rotates before the first write. Test in Task 1.
- `logs/services/` missing: created (recursive). Test in Task 1.
- Directory not writable / path is a file: writer disables itself, no throw. Test in Task 1.
- `LOG_LEVEL=debug` lines must reach the file too (no per-stream level filter). Test in Task 2.

---

### Task 1: Rotating service log writer

**Files:**
- Create: `packages/core/src/utils/serviceLogFile.ts`
- Test: `packages/core/test/serviceLogFile.test.ts`

**Interfaces:**
- Produces:
  - `export const SERVICE_LOG_MAX_BYTES = 20 * 1024 * 1024;`
  - `export const SERVICE_LOG_MAX_FILES = 5;`
  - `export interface LogLineWriter { write(line: string): void }`
  - `export function createRotatingLogFile(filePath: string, limits?: { maxBytes?: number; maxFiles?: number }, onError?: (error: unknown) => void): LogLineWriter` — creates the parent directory, opens in append mode, tracks the size from the existing file. Before a write that would push a non-empty file past `maxBytes`, closes it, deletes `.<maxFiles>`, renames `.<n>`→`.<n+1>` down to `.log`→`.1`, reopens. On any error: calls `onError` once (default: one line to `process.stderr` without the error text's file contents), closes the fd if open, and turns every later `write` into a no-op.
  - `export function serviceNameForEntry(entry: string | undefined): string | null` — basename of `entry` without extension, mapped per Global Constraints.
  - `export function openServiceLogFile(env: NodeJS.ProcessEnv, entry: string | undefined, cwd: string): LogLineWriter | null` — returns `null` unless the Global Constraints' conditions hold and the service name is known; otherwise `createRotatingLogFile(join(cwd, 'logs', 'services', `${name}.log`))`.

- [ ] **Step 1: Write the failing tests** in `packages/core/test/serviceLogFile.test.ts` (each test in its own `mkdtempSync` dir, removed in `after`):
  - `appends lines and creates the directory`: writer on `<tmp>/a/b/x.log`; write `"one\n"`, `"two\n"`; file content `"one\ntwo\n"`.
  - `rotates before the line that would exceed the limit`: `maxBytes: 10, maxFiles: 2`; write `"12345\n"`, `"12345\n"`; `x.log` = `"12345\n"`, `x.log.1` = `"12345\n"`.
  - `keeps at most maxFiles rotated files`: `maxBytes: 4, maxFiles: 2`; write `"1111\n"`, `"2222\n"`, `"3333\n"`, `"4444\n"`; `x.log` = `"4444\n"`, `.1` = `"3333\n"`, `.2` = `"2222\n"`, `.3` does not exist.
  - `writes an oversized line whole without looping`: `maxBytes: 4`; write `"0123456789\n"` to an empty file; `x.log` holds it, `.1` does not exist; a second write `"z\n"` rotates it to `.1`.
  - `resumes the size of an existing file`: pre-write `"12345678\n"` to `x.log`; writer with `maxBytes: 10`; write `"abc\n"`; `.1` = `"12345678\n"`, `x.log` = `"abc\n"`.
  - `disables itself after an error`: make `<tmp>/blocked` a regular file and open a writer on `<tmp>/blocked/x.log` with an `onError` spy; two writes don't throw; spy called exactly once.
  - `serviceNameForEntry maps entry scripts`: `/usr/src/app/dist/src/daemon.js`→`daemon`, `.../worker.js`→`worker`, `.../dist/packages/api/server.js`→`api`, `.../indexing_worker.js`→`indexing-worker`, `.../allInOne.js`→`all-in-one`, `src/worker.ts`→`worker`, `.../migrate.js`→`null`, `undefined`→`null`.
  - `openServiceLogFile honours the gates`: with `cwd = tmp`, entry `worker.js`: returns non-null for `{ NODE_ENV: 'production' }`; `null` for `NODE_ENV: 'development'`, for `PROPR_SERVICE_LOGS: '0'`, for `NODE_TEST_CONTEXT: 'child-v8'`, and for entry `migrate.js`. Writing through the non-null writer creates `<tmp>/logs/services/worker.log`.

- [ ] **Step 2: Run to verify failure**
  Run: `npx tsx --test packages/core/test/serviceLogFile.test.ts`
  Expected: FAIL, cannot find module `../src/utils/serviceLogFile.js`.

- [ ] **Step 3: Implement `packages/core/src/utils/serviceLogFile.ts`** per Interfaces, with `fs.openSync(path, 'a')`, `fs.writeSync`, `fs.fstatSync` for the starting size, `fs.renameSync`/`fs.rmSync({ force: true })` for rotation. Count bytes with `Buffer.byteLength`. Rotation condition: `size > 0 && size + bytes > maxBytes`.

- [ ] **Step 4: Run to verify pass**
  Run: `npx tsx --test packages/core/test/serviceLogFile.test.ts`
  Expected: all tests pass.

- [ ] **Step 5: Lint/typecheck and commit**
  Run: `npx eslint packages/core/src/utils/serviceLogFile.ts packages/core/test/serviceLogFile.test.ts && npm run typecheck --workspace=packages/core`
  ```bash
  git add packages/core/src/utils/serviceLogFile.ts packages/core/test/serviceLogFile.test.ts
  git commit -m "Add a size-rotating service log file writer"
  ```

### Task 2: Wire the file into the logger and document it

**Files:**
- Modify: `packages/core/src/utils/logger.ts:1-46` (production branch only)
- Test: `packages/core/test/serviceLogPersistence.test.ts`
- Modify: `docs/docs/operations/troubleshooting.md` (the "Logs, in order of usefulness" list, ~line 34)
- Modify: `docs/docs/operations/maintenance.md` (~line 104, the same bullet)

**Interfaces:**
- Consumes: `openServiceLogFile(env, entry, cwd): LogLineWriter | null` from Task 1.

- [ ] **Step 1: Write the failing test** `packages/core/test/serviceLogPersistence.test.ts`, modelled on `packages/core/test/loggerStreamIsolation.test.ts` (spawn `node_modules/.bin/tsx` on a script in a temp workspace, `env` copied from `process.env` with `NODE_TEST_CONTEXT` deleted, `cwd` = the temp workspace):
  - `writes a known service's logs to logs/services and stdout`: script named `worker.ts` importing the logger and calling `logger.debug("persist probe debug")` and `logger.info("persist probe info")`, env `NODE_ENV=production`, `LOG_LEVEL=debug`; stdout matches both probes; `<ws>/logs/services/worker.log` exists and matches both probes.
  - `writes no file for an unknown entry`: same with script `probe.ts`; `<ws>/logs/services` does not exist.
  - `writes no file when PROPR_SERVICE_LOGS=0`: script `worker.ts` in a second workspace, env adds `PROPR_SERVICE_LOGS=0`; no `logs/services`.

- [ ] **Step 2: Run to verify failure**
  Run: `npx tsx --test packages/core/test/serviceLogPersistence.test.ts`
  Expected: first test FAILS (no `worker.log`); the other two pass.

- [ ] **Step 3: Implement in `logger.ts`**: in the `logFileDescriptor === 1` production branch, call `openServiceLogFile(process.env, process.argv[1], process.cwd())`; when it returns a writer, pass pino a destination object whose `write(line)` writes to `pino.destination(1)` and then to the writer; otherwise keep `pino(baseOptions)` unchanged. Do not use `pino.multistream` (its per-stream default level `info` would drop debug lines). The `streamWrite` hook stays as is, so both outputs get the redacted line.

- [ ] **Step 4: Run to verify pass**
  Run: `npx tsx --test packages/core/test/serviceLogPersistence.test.ts packages/core/test/loggerStreamIsolation.test.ts packages/core/test/serviceLogFile.test.ts`
  Expected: all pass.

- [ ] **Step 5: Docs.** In both docs pages, add after the `logs/` mount bullet: service logs are also written to `<PROPR_LOGS_DIR>/services/<service>.log` (`api`, `worker`, `daemon`, `indexing-worker`, `all-in-one`), survive container recreation, rotate at 20 MB keeping 5 older files (`.log.1` newest … `.log.5`), and `PROPR_SERVICE_LOGS=0` in `.env` turns them off. In troubleshooting, add `tail -f logs/services/worker.log` next to the `docker logs` examples with a note that it still has lines from before a restart.

- [ ] **Step 6: Lint, typecheck, commit**
  Run: `npx eslint packages/core/src/utils/logger.ts packages/core/test/serviceLogPersistence.test.ts && npm run typecheck --workspace=packages/core`
  ```bash
  git add packages/core/src/utils/logger.ts packages/core/test/serviceLogPersistence.test.ts docs/docs/operations/troubleshooting.md docs/docs/operations/maintenance.md
  git commit -m "Keep service logs in the mounted logs directory across restarts"
  ```
