# Own app and UI images from a fork

## Why

A fork carries fixes on top of upstream `main` and wants a host to run them
with `propr start` instead of the released `propr/app` and `propr/ui` images.

## Approaches

1. **Build a matching CLI package (chosen).** The workflow builds the app and
   UI images and a `propr-cli` tarball whose launcher `manifest.json` names
   those images. The host installs the tarball. Launcher and app always come
   from the same commit, and an `npm update` cannot silently undo the switch.
2. Edit `manifest.json` inside the installed release CLI by hand. No CLI build,
   but it pairs an old launcher with a newer app, and a reinstall reverts it.
3. Add image override variables to the launcher. It still needs a new CLI, so
   it adds code without removing a step.

## Design

- New workflow `.github/workflows/own-images.yml`, `workflow_dispatch` only,
  input `ref` (default `main`). It does not run in `integry/propr`.
- Build version: `<package.json version>-g<short sha>`, e.g. `0.9.4-g892f1e3`
  (a valid semver prerelease, so the CLI and app report which commit they are).
  The workflow sets it in the checkout before building, without committing.
- Images: `ghcr.io/<owner>/propr/app` and `.../propr/ui`, built for
  linux/amd64 with `scripts/build-images.sh --sha-only --only app,ui`
  (`DOCKERHUB_NS=ghcr.io/<owner>/propr`), then tagged `<build version>` and
  `sha-<full sha>` and pushed with the workflow's `GITHUB_TOKEN`.
- CLI: `npm run cli:pack`, then a small tested script rewrites the staged
  launcher manifest: app and UI point at the new images. `registry` stays
  `propr`, because the launcher probes freshness only for images under it, and
  docs and agent stay on upstream's released images. The app does not run
  tasks on the manifest's agent image: it pulls or builds its own
  `propr/agent:bundle-…` tag (see the guide). The tarball is attached to a GitHub
  prerelease `own-<build version>` so a host can install it by URL with no
  token.
- A check step runs the built app image and compares the reported version.
- Guide `docs/operations/own-images.md`: one-time setup (package visibility
  public), how to switch, how to roll back, checks after the switch, and the
  CI follow-up hazard below.

## Facts the guide must carry

- Upstream `main` adds about 37 database migrations after 0.9.4. The release
  app will not start on a migrated database, so rolling back means restoring
  the data directory backed up before the switch, then
  `npm i -g propr-cli@0.9.4`.
- Upstream #4161 makes CI-failure follow-ups actually start. A follow-up's own
  commit can fail a PR-title check (for example a commit-format check on an
  `[Epic] ...` title) and start the next follow-up. Fix the epic title or set
  `nonBlockingChecks: ["commit-format"]` on the repository before switching.

## Out of scope

The agent and docs images, smoke tests beyond the version check, and running
the workflow or changing any host.
