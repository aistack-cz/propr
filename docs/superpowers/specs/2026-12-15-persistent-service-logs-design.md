# Persistent service logs

## Why

The api, worker, daemon, indexing-worker and all-in-one services log with pino
to stdout only. Those logs exist only as container logs, so they are lost
whenever a container is recreated (restart, `propr start`, upgrade). Run
transcripts (`logs/executions/`) and the database already survive. Operators
need the service logs from before a restart to find out what went wrong.

## Goals

- Each long-running service's logs survive container recreation.
- Disk use is bounded per service.
- The docs say where the files are.

## Non-goals

- No change to run transcripts, the managed diagnostics spool
  (`PROPR_MANAGED_LOGS`) or the container log driver.
- No new npm dependency.
- No UI for browsing the files.

## Approaches considered

1. **Logger tees to a rotating file in the mounted logs directory (chosen).**
   The host `logs/` directory is already mounted at `/usr/src/app/logs` in every
   app container, by both the launcher and `docker-compose.yml`. Writing there
   needs no launcher or compose change, works the same under Docker, Docker
   Desktop and podman, and is a small, self-contained change.
2. **`--log-driver=journald` in the launcher.** Rotation comes from journald,
   but Docker Desktop has no journald, so it needs host detection and a setting,
   and compose users are not covered.
3. **Enable the managed diagnostics spool.** Built for hosted fleets: it needs
   `PROPR_INSTANCE_ID` (which also drives the tunnel URL) and caps all
   application logs at 8 MB in one SQLite source.

## Design

- **Output.** In production (`NODE_ENV=production`, not under the node test
  runner), the base pino logger writes each line to stdout as today and also
  to `logs/services/<service>.log`, resolved against the working directory
  (`/usr/src/app/logs/services/` in the containers). The existing
  `streamWrite` hook (redaction and managed capture) runs before both outputs,
  so the file holds exactly what stdout gets.
- **Service name** from the entry script basename (`process.argv[1]`, extension
  stripped):

  | entry script | file |
  | --- | --- |
  | `daemon` | `daemon.log` |
  | `worker` | `worker.log` |
  | `server` (`packages/api/server`) | `api.log` |
  | `indexing_worker` | `indexing-worker.log` |
  | `allInOne` | `all-in-one.log` |

  Any other entry (CLI, migrations, scripts, tests) writes no file, so host
  commands never leave stray log files.
- **Rotation.** A small module in `packages/core/src/utils/` opens the file in
  append mode and writes synchronously (no lost lines on crash). When a write
  would take the file past 20 MB, it renames `.log.4`→`.log.5` … `.log`→`.log.1`
  (the oldest is dropped) and reopens `.log`. At most 6 files per service,
  about 120 MB. Size and count are constants. The starting size is read from
  the existing file, so a restart continues where the previous container left
  off.
- **Failure.** Any error opening, writing or rotating the file disables the
  file output for the rest of the process, after one line to stderr. stdout
  logging is never affected.
- **Setting.** `PROPR_SERVICE_LOGS=0` turns the file output off. Default on.
- **Docs.** `docs/docs/operations/troubleshooting.md` and `maintenance.md`:
  where the files are (`<PROPR_LOGS_DIR>/services/`), the rotation cap and the
  off switch.

## Tests

- Rotator: appends; rotates at the limit; keeps at most 5 old files; resumes the
  size of an existing file; disables itself after a write error without
  throwing.
- Service name: each known entry maps to its name; unknown entries give none.
- Logger wiring: file output is created only when enabled and a service name is
  known.

## Left to the builder

- Exact module and function names, and how the logger composes stdout and the
  file (for example `pino.multistream`).
