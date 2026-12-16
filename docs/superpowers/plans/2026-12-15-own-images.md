# Own Images Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fork can build its app and UI images plus a matching `propr-cli` tarball from any commit and publish them to ghcr.io, and a host can switch `propr start` to them and back.

**Architecture:** A small helper `scripts/own-images.mjs` holds the pure decisions (build version, image tags, launcher manifest) and two commands (`plan`, `cli`). A dispatch-only workflow calls the existing `scripts/build-images.sh --sha-only` for the images and the existing exported `buildStandalonePackage({ version, manifest })` for the CLI, so no upstream file changes. A guide documents switch, rollback and checks.

**Tech Stack:** Node ESM scripts, `node:test`, GitHub Actions, docker buildx, ghcr.io, `gh release`.

**Spec:** `docs/superpowers/specs/2026-12-15-own-images-design.md`

## Global Constraints

- Build version: `<root package.json version>-g<first 7 chars of sha>`, e.g. `0.9.4-g892f1e3`. The sha must be 40 lowercase hex.
- Namespace: `ghcr.io/<lowercased repository owner>/propr`; images `<ns>/app`, `<ns>/ui`, tags `<build version>` and `sha-<full sha>`.
- Launcher manifest: `version` = build version, `git_sha` = sha, `registry` unchanged, `images.app`/`images.ui` = `<ns>/{app,ui}:<build version>`, every other image entry copied unchanged from `docker/launcher/manifest.json`.
- Release tag `own-<build version>`, prerelease, target = sha, asset = the CLI tarball.
- Workflow: `workflow_dispatch` only, input `ref` default `main`, job `if: github.repository != 'integry/propr'`, `runs-on: ubuntu-24.04`, linux/amd64 only, action pins copied from `dev-app-image.yml`.
- Do not modify package.json versions, `build-images.sh`, `build-publish.mjs` or the launcher.
- No company, client, host or internal path names anywhere in code, tests, docs or commits.

## Review Focus

- Owner with capitals (`My-Org`): ghcr rejects uppercase → namespace must be lowercased (test in Task 1).
- Short sha that is all digits with a leading zero (`0123456`): the `g` prefix keeps the semver prerelease valid (test in Task 1).
- Re-running for the same commit: the release already exists → upload with `--clobber` instead of failing (workflow assertion in Task 2).
- `docker/launcher/manifest.json` gaining a new image key upstream: it must be carried through unchanged (test in Task 1 uses an extra key).
- Rollback after migrations: guide must make the data backup a required step before the switch (Task 3).

---

### Task 1: Helper script

**Files:**
- Create: `scripts/own-images.mjs`
- Test: `test/ownImages.test.mjs`

**Interfaces:**
- Produces:
  - `ownBuildVersion(baseVersion: string, sha: string): string`, throws `Error` if sha is not `/^[0-9a-f]{40}$/`.
  - `ownNamespace(owner: string): string` → `ghcr.io/${owner.toLowerCase()}/propr`; throws on empty owner.
  - `ownImageTags(namespace: string, name: 'app'|'ui', version: string, sha: string): string[]` → `[<ns>/<name>:<version>, <ns>/<name>:sha-<sha>]`.
  - `ownLauncherManifest(base: object, { namespace, version, sha }): object` (see Global Constraints; does not mutate `base`).
  - CLI `node scripts/own-images.mjs plan --sha <sha> --owner <owner>` prints `key=value` lines for `$GITHUB_OUTPUT`: `sha`, `version`, `namespace`, `release_tag`.
  - CLI `node scripts/own-images.mjs cli --sha <sha> --owner <owner> --out <dir>` builds the package via `buildStandalonePackage({ version, manifest })` from `packages/cli/scripts/build-publish.mjs`, runs `npm pack --ignore-scripts --pack-destination <dir>` in the returned `stageDir`, prints `tarball=<absolute path>`.
  - Main runs only when the file is executed directly (same guard as other scripts), so tests can import it.

- [ ] **Step 1: Write failing tests** in `test/ownImages.test.mjs`:
  - `ownBuildVersion('0.9.4', '892f1e3f2' + 'a'.repeat(31))` → `'0.9.4-g892f1e3'`; sha `'0123456' + 'a'.repeat(33)` → `'0.9.4-g0123456'`; `ownBuildVersion('0.9.4', 'abc')` and an uppercase sha throw.
  - `ownNamespace('My-Org')` → `'ghcr.io/my-org/propr'`; `ownNamespace('')` throws.
  - `ownImageTags('ghcr.io/o/propr', 'app', '0.9.4-gaaaaaaa', 'a'.repeat(40))` deep-equals the two tags.
  - `ownLauncherManifest` with base `{ version: '0.9.4', git_sha: 'x', registry: 'propr', images: { app: 'propr/app:0.9.4', ui: 'propr/ui:0.9.4', docs: 'propr/docs:0.9.4', agent: 'propr/agent:0.9.4', redis: 'redis:7-alpine', extra: 'e:1' } }` → app/ui on the namespace with the build version, docs/agent/redis/extra and `registry` unchanged, `version`, `git_sha` replaced, base object unchanged.
  - The real `docker/launcher/manifest.json` passes through `ownLauncherManifest` with only `app` and `ui` image entries changed.
  - `plan` command (spawn `node scripts/own-images.mjs plan --sha <sha> --owner O`) prints exactly the four `key=value` lines.

- [ ] **Step 2: Run** `node --test test/ownImages.test.mjs` → FAIL (module missing).
- [ ] **Step 3: Implement** `scripts/own-images.mjs` with the interfaces above; parse args with `node:util` `parseArgs`; root version read from `package.json`.
- [ ] **Step 4: Run** `node --test test/ownImages.test.mjs` → PASS. Also `npx eslint scripts/own-images.mjs test/ownImages.test.mjs`.
- [ ] **Step 5: Commit** `build: add helper for building images from a fork`.

### Task 2: Workflow

**Files:**
- Create: `.github/workflows/own-images.yml`
- Modify: `test/ownImages.test.mjs` (workflow assertions)

**Interfaces:**
- Consumes: Task 1 `plan` and `cli` commands.

Steps in the job, in order: checkout `inputs.ref` (`persist-credentials: false`); setup-node (`.nvmrc`, npm cache); `npm ci`; `plan` → `$GITHUB_OUTPUT`; build `DOCKERHUB_NS=<ns> GIT_SHA=<sha> IMAGE_SOURCE=IMAGE_URL=https://github.com/${{ github.repository }} ./scripts/build-images.sh --sha-only --only app,ui --platform linux/amd64`; check: `docker run --rm --network none --pull never --entrypoint node <ns>/app:<sha> -e 'process.exit(process.env.PROPR_BUILD_SHA === process.argv[1] ? 0 : 1)' <sha>`; tag `<ns>/{app,ui}:<sha>` with both `ownImageTags`; `docker login ghcr.io` with `GITHUB_TOKEN` via `--password-stdin` and an isolated `DOCKER_CONFIG` under `$RUNNER_TEMP` (removed in an `always()` step); push the four tags; `cli` → tarball; `gh release view` → `gh release upload --clobber` else `gh release create <release_tag> <tarball> --prerelease --target <sha> --title "ProPR <version>" --notes <install and image lines>`; step summary listing the image refs and the install command `npm i -g <release asset URL>`.

- [ ] **Step 1: Write failing tests** (parse YAML with `yaml` like `devAppImage.test.mjs`): triggers are exactly `workflow_dispatch` with input `ref` default `main`; the job's `if` excludes `integry/propr`; top-level `permissions` is `contents: read`, job permissions are `contents: write` and `packages: write` only; the build step runs `build-images.sh --sha-only --only app,ui --platform linux/amd64`; every `uses:` is pinned to a 40-hex SHA; the release step contains `--clobber` and `--prerelease`; no step text contains `docker.io` or `DOCKERHUB_TOKEN`.
- [ ] **Step 2: Run** `node --test test/ownImages.test.mjs` → FAIL (file missing).
- [ ] **Step 3: Write** `.github/workflows/own-images.yml` as described; header comment says what it publishes and that it is started by hand.
- [ ] **Step 4: Run** the test → PASS; validate with `npx actionlint` if available, else YAML parse only.
- [ ] **Step 5: Commit** `build: add a dispatch workflow that publishes app and UI images to ghcr`.

### Task 3: Guide

**Files:**
- Create: `docs/operations/own-images.md`

Sections: what gets published (refs, tags, release asset); one-time setup (make the `propr/app` and `propr/ui` ghcr packages public; run the workflow from the Actions tab with a ref); before switching (resolve the CI follow-up hazard: fix the epic PR title format or set `nonBlockingChecks: ["commit-format"]` on each repository whose PR-title check an agent cannot fix; `propr stop`; back up the stack root's `data/` directory, required because the newer app migrates the database and the release app does not start on it); switch (`npm i -g <asset URL>`, `propr --version` shows the build version, `propr start`); checks after the switch (`podman ps`/`docker ps` images are the ghcr refs, `/health` or Settings → About shows the commit, the UI loads, a small test issue runs an agent task to a PR, a CI-failure follow-up does not loop, logs free of migration errors); do not use `propr update` or the in-app updater, they install upstream releases; rollback (`propr stop`, restore `data/`, `npm i -g propr-cli@<release version>`, `propr start`, check images are `propr/app:<release>`).

- [ ] **Step 1: Write** the guide (plain, short, generic: no host names).
- [ ] **Step 2: Check** the guide names no private host, organisation or path; docs build is not needed (the file is outside `docs/docs`).
- [ ] **Step 3: Commit** `docs: explain switching a launcher to images built from a fork`.

### Task 4: Verification

- [ ] `node --test test/ownImages.test.mjs` passes; `npm run lint -- --max-warnings 0` and `npm run typecheck` pass.
- [ ] Local dry run of the CLI command: `node scripts/own-images.mjs cli --sha $(git rev-parse HEAD) --owner example --out <scratch>`; unpack the tarball and confirm `package/package.json` version and `package/dist/orchestrator/manifest.json` images.
- [ ] `git log` shows the commits; no push.
