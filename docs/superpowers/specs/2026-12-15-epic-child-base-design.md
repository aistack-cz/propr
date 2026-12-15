# Epic child issues always run on their epic branch

## Why
The base branch of an issue run comes only from the issue's `base-*` labels, falling back to the
plan's base branch. A child issue of an epic that lost (or never got) its `base-*` label is built
from the plan base (usually the default branch) and its pull request targets that branch, so the
work lands outside the epic and the epic pull request drifts from its children.

## Goal
A child issue of an epic is always built on the epic branch, label or not. When the epic branch
cannot be determined, the issue is held with a clear notice instead of running elsewhere.

Non-goals: resolving conflicts of the epic pull request itself; changing how the epic queue labels issues.

## Approach
Single decision point: `resolveDispatchTargets` in `src/jobs/issueJobDispatcher.ts`, which every
issue run passes through. A new lookup next to `findPlanBaseBranchForIssue`
(`packages/core/src/services/planBaseBranchLookup.ts`) reports the issue's epic:

- not an epic child: no `plan_issues` row, the plan has landed (`task_drafts.landed_at`), the plan's
  queue has `use_epic = false`, the queue was cancelled before an epic label was stored, or (without a
  queue) the plan records no epic label and no epic PR. When an issue is in several plans, the newest
  `plan_issues` row counts;
- epic child with a known branch: `context_config.epicLabel` = `base-<branch>`;
- epic child with an unknown branch: epic plan (queue `use_epic = true`, or a recorded epic PR) but no stored label.

Dispatcher behaviour:
- known epic branch: the only base is the epic branch; other `base-*` labels are ignored with a warning.
  If the issue carries other `base-*` labels and GitHub reports the epic branch missing (404), the epic
  is treated as gone (an old epic that merged or was abandoned before `landed_at` existed) and the
  labels win;
- unknown branch, issue has `base-*` labels: unchanged (labels win; covers a selector that failed to save);
- unknown branch, no `base-*` label: hold. Post a notice on the issue (`publishRepeatedNotice`, as for an
  unknown agent alias), record the dispatch failure and fail with `UnrecoverableError`;
- not an epic child: unchanged.

Alternatives dropped: holding every epic child that lacks the label (blocks needlessly when the branch is
known); a repository setting to keep the old behaviour (no sensible use for an epic child off its epic).

No setting, no migration.
