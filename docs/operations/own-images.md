# Running images built from a fork

A fork can run its own build of ProPR through `propr start`. The
**Own Images** workflow (`.github/workflows/own-images.yml`) builds one commit
of the fork and publishes:

- `ghcr.io/<owner>/propr/app` and `ghcr.io/<owner>/propr/ui`, tagged
  `<version>-g<short sha>` (for example `0.9.4-g892f1e3`) and `sha-<full sha>`;
- a `propr-cli` package of the same version, attached to the prerelease
  `own-<version>-g<short sha>`. Its launcher manifest names those two images.
  The docs, Redis and tunnel images stay the ones the release manifest names.

The workflow builds the commit's own `scripts/own-images.mjs`, so `ref` must
contain this change: a release tag or a branch cut before it fails at once.

**The agent image is not the release one.** Tasks do not run on the
manifest's `propr/agent:<release>`. The app works out its own tag,
`propr/agent:bundle-<CLI versions hash>-<content hash>`, from the commit's
`Dockerfile.agent`, agent scripts and default CLI versions. It pulls that tag
from Docker Hub when upstream published it, and otherwise the worker builds it
locally. A fork commit usually needs the local build: the first agent task
waits for it, and the host needs several GB of free disk for it.

`propr start` reads its images only from the manifest inside the installed
CLI. Installing the fork's package is therefore the switch, and installing the
release package again is the way back. The launcher and the app always come
from the same commit.

## One-time setup

1. Run **Own Images** once from the fork's Actions tab (input `ref`, default
   `main`).
2. In the fork owner's packages, open `propr/app` and `propr/ui` and set their
   visibility to **Public**. A host can then pull them without a registry
   login. Later builds keep that visibility.

## Before switching

1. **CI follow-ups start working.** Newer ProPR detects its own GitHub App bot
   correctly, so failed-CI follow-ups that a release silently dropped now
   start. A follow-up whose own commit fails a check the agent cannot fix
   starts the next follow-up, and so on. A typical case is a commit-format or
   PR-title check failing on an `[Epic] ...` title. On every repository with
   such a check, do one of these before switching:
   - fix the title format the check rejects, or
   - add the check to **Checks that never block automation**
     (Repositories → repository → Automation), that is
     `nonBlockingChecks: ["commit-format"]`.
2. **Back up the data. This step is required.** The newer app runs database
   migrations on start, and the release app does not start on a migrated
   database. Stop the stack with `propr stop`, then copy the stack root's
   `data/` directory (the root that holds `.env`, `data/`, `logs/` and
   `repos/`) to a safe place.
3. Note the release you are on: `propr --version`.

## Switching

```bash
npm i -g https://github.com/<owner>/propr/releases/download/own-<version>/propr-cli-<version>.tgz
propr --version          # shows <version>-g<short sha>
propr start --restart
```

The prerelease page shows the exact install command.

Do not use `propr start --channel dev` or the in-app updater while you run a
fork build. Both install upstream images. If the stack root holds
`.propr-dev-images.json` from an earlier dev channel, it overrides the
manifest; switch back to stable first.

## Checks after the switch

- `docker ps` (or `podman ps`) shows the app containers on
  `ghcr.io/<owner>/propr/app:<version>` and the UI on `.../ui:<version>`.
- The API's `/health` response shows the built commit in `build.sha`.
  Settings → About & updates shows only the package version, the same as the
  release.
- The logs of the API and the daemon show the migrations finished, with no
  migration errors.
- The UI loads and lists the repositories and the recent tasks.
- The worker log shows the `propr/agent:bundle-…` image pulled or built, and
  `docker images propr/agent` lists it.
- A small test issue runs an agent task through to a pull request. This
  confirms the agent image resolves.
- On a pull request with a failing check: one follow-up per head commit, and no
  chain of follow-ups on a check listed as non-blocking.

## Rolling back

```bash
propr stop
# restore the data/ directory saved before the switch
npm i -g propr-cli@<release version>
propr --version          # shows the release
propr start --restart
```

Then check that the containers run `propr/app:<release version>` and
`propr/ui:<release version>`. Work done on the fork build after the backup is
lost with the restore; let running tasks finish before rolling back.
