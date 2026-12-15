# Automatic merge-conflict resolution for draft pull requests

## Intent

Automatic merge-conflict resolution skips draft pull requests. Epic pull requests are always opened as drafts, so an
epic branch that falls behind a moving base branch is never de-conflicted. Conflict resolution should cover draft pull
requests, epic pull requests included, while pull requests that are not drafts behave exactly as before.

## Goals

- A conflicted, ProPR-managed draft pull request is queued for resolution by every detection path: pull request events,
  base-branch pushes (fan-out) and the periodic sweep.
- An epic pull request counts as ProPR-managed even when it carries no labels and no task row.

## Non-goals

- No new setting. The existing instance and repository switches (`auto_resolve_merge_conflicts`, per-repository
  `--auto-resolve-conflicts`) and the attempt cap (`auto_resolve_merge_conflicts_max_attempts`) still govern everything.
- No change to the resolution job itself (`src/jobs/processMergeConflictJob.ts`), which never looked at draft state.
- No change to auto-merge, readiness gates or anything else that treats drafts specially.

## Anti-goals

- Touching human pull requests: a draft is resolved only when ProPR already considers the pull request its own.
- Changing behaviour for pull requests that are not drafts.

## Approaches

1. **Remove the draft skips and recognise epic pull requests (chosen).** Smallest change; drafts become ordinary
   candidates and the existing managed-PR check gains epic recognition.
2. **Remove the skips behind a per-repository setting** (`auto_resolve_merge_conflicts_include_drafts`, default on).
   Rejected: only a repository whose people keep their own ProPR-touched drafts would want it, and the extra setting
   costs migration, UI and CLI surface.
3. **Remove the skips only.** Rejected: a fresh epic pull request has no trigger label, no `llm-*` label and no task
   row, so it would still be skipped as `not_propr_pull_request`.

## Design

`packages/core/src/webhook/mergeConflictAutoResolve.ts`:

- Delete both `draft` checks in `maybeQueueConflictResolution` (before and after mergeability polling) and the
  `!pr.isDraft` filter in the fan-out page listing.
- Remove `draft_pull_request` from `ConflictSkipReason` and from the reason list in the header comment.
- `isProprManagedPullRequest` also accepts a pull request whose head branch is an epic branch (`isEpicBranch`) held by a
  plan, using `resolveEpicPullRequestPlan`. The head branch is passed in by callers that have it (automatic detection,
  `/merge`). The lookup runs only for epic branch names, after the label checks, and a failed lookup counts as not
  managed, like the task-row lookup. Tests mock the lookup module, as the existing tests mock the database.

Docs: drop the `draft_pull_request` row from the skip-reason table in `docs/docs/features/pr-followup.md` and say that
drafts, epic pull requests included, are resolved like any other ProPR pull request.

## Tests (written first)

- A conflicted draft pull request is queued from a pull request event and from the fan-out/sweep listing.
- A pull request converted to draft during mergeability polling is still queued when conflicted.
- An unlabelled pull request on an epic branch held by a plan is ProPR-managed; one on an epic branch no plan holds,
  and an unlabelled non-epic draft without a task row, are still skipped as `not_propr_pull_request`.
- Existing tests asserting `draft_pull_request` are updated to the new behaviour.

## Left to the builder

Exact test placement (`test/mergeConflictDetector.test.ts`, `packages/core/test/`), and whether the epic lookup goes
through a dynamic import to avoid an import cycle.
