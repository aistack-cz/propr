# Draft PR Conflict Resolution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatic merge-conflict resolution queues conflicted draft pull requests, epic pull requests included, exactly like ready ones.

**Architecture:** Remove the three draft skips in `mergeConflictAutoResolve.ts` and teach `isProprManagedPullRequest` to recognise an epic pull request from its head branch via the existing `resolveEpicPullRequestPlan` lookup. The resolution job is untouched.

**Tech Stack:** TypeScript (ESM), Node 24 `node:test` with `mock.module`, knex.

**Spec:** `docs/superpowers/specs/2026-12-15-draft-pr-conflict-resolution-design.md`

## Global Constraints

- No new setting; existing `auto_resolve_merge_conflicts`, per-repository override and `auto_resolve_merge_conflicts_max_attempts` still govern.
- Non-draft behaviour unchanged; the resolution job (`src/jobs/processMergeConflictJob.ts`) unchanged.
- Human pull requests stay untouched: a draft is resolved only when it is ProPR-managed.
- Commit subjects follow the repo's style: imperative sentence, no prefix (e.g. "Resolve merge conflicts on draft pull requests"). End messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No mention of any company, client, host machine or internal path in code, tests, docs or commits.

## Review Focus

1. Epic plan lookup throws (DB error) → PR treated as not managed, logged at warn, detection keeps going (test in Task 2).
2. Unlabelled PR on an epic-shaped branch that no plan holds → still `not_propr_pull_request` (test in Task 2).
3. Non-epic branch names never trigger the plan lookup (cost: the sweep evaluates up to 30 PRs per repo) (test in Task 2).
4. `/merge` on an unlabelled epic PR is queued (test in Task 2).
5. A draft that is also a fork with a deleted head repo is still `fork_pull_request` (existing check order preserved; covered by keeping the check, no new test needed).

---

### Task 1: Drafts are ordinary candidates

**Files:**
- Modify: `packages/core/src/webhook/mergeConflictAutoResolve.ts` (header comment ~l.21-34, `ConflictSkipReason` ~l.35-44, `maybeQueueConflictResolution` l.286 and l.294-295, `listFanoutPage` l.414)
- Modify: `docs/docs/features/pr-followup.md` (skip-reason table row l.245, plus one sentence in "Automatic Merge-Conflict Resolution" that drafts, epic pull requests included, are resolved like any other ProPR pull request)
- Test: `test/mergeConflictDetector.test.ts`

**Interfaces:**
- Produces: `ConflictSkipReason` without `'draft_pull_request'`.

- [ ] **Step 0: Install dependencies in the worktree** — `npm ci`. Then `npm run test:prepare` if `node --test test/mergeConflictDetector.test.ts` fails on missing workspace builds.

- [ ] **Step 1: Rewrite the draft tests to the new behaviour**

Replace `'closed and draft PRs are skipped with a reason'` with two tests:
- `'closed PRs are skipped with a reason'`: PR 42 `{ state: 'closed' }` → `reason === 'pull_request_closed'`, no enqueue.
- `'a conflicted draft PR is queued'`: `routeGitHub({ 43: [{ draft: true }] })`, event for 43 → `outcome === 'queued'`, `mockQueueAdd` called once.

Replace `'a PR converted to draft while mergeability is polled ...'` with `'a PR converted to draft while mergeability is polled is still queued'`: reads `[{ mergeable: null }, { mergeable: false, draft: true }]` → `outcome === 'queued'`, `sleeps` deep-equals `[2000]`.

Replace `'drafts and unmanaged PRs never cause detail reads, ...'` with `'conflicted drafts are queued from the fan-out, unmanaged PRs never cause detail reads, and unknown mergeability waits for a later sweep'`: `routeGitHub({ 1: [{ mergeable: null }], 2: [{ draft: true }], 3: [{ labels: [] }] })` → outcomes/reasons in order `mergeability_unknown`, `queued`, `not_propr_pull_request` (map each result to `result.reason ?? result.outcome`); `graphql` called once, `request` called 0 times, `mockQueueAdd` called once.

- [ ] **Step 2: Run and confirm the three new tests fail**

Run: `node --test test/mergeConflictDetector.test.ts`
Expected: FAIL on the three tests (reason `draft_pull_request` / draft filtered out).

- [ ] **Step 3: Remove the skips** — delete both `draft` checks in `maybeQueueConflictResolution` (and the comment above the second), drop `!pr.isDraft &&` from the fan-out filter, remove `'draft_pull_request'` from `ConflictSkipReason` and its header-comment line. Leave `draft` on `ConflictPullRequest` and `isDraft` in the GraphQL query/type only if still used; otherwise remove them too. Update the docs table/sentence.

- [ ] **Step 4: Run tests and typecheck**

Run: `node --test test/mergeConflictDetector.test.ts packages/core/test/mergeConflictAutoResolveAttempts.test.ts && npm run typecheck`
Expected: all pass; `grep -rn draft_pull_request packages src test docs/docs` returns nothing.

- [ ] **Step 5: Commit** — "Resolve merge conflicts on draft pull requests".

### Task 2: Epic pull requests count as ProPR-managed

**Files:**
- Modify: `packages/core/src/webhook/mergeConflictAutoResolve.ts` (`isProprManagedPullRequest` ~l.136, its call in `maybeQueueConflictResolution` ~l.288)
- Modify: `packages/core/src/webhook/mergeConflictDetector.ts:63` (`handleMergeCommand` call)
- Test: `test/mergeConflictDetector.test.ts`

**Interfaces:**
- Consumes: `resolveEpicPullRequestPlan(repository: string, pullRequest: { number: number; headBranch: string }): Promise<EpicPullRequestPlan | null>` from `packages/core/src/services/epicReviewContext.ts`; `isEpicBranch(name: string): boolean` from `packages/core/src/services/epicPRService.ts`.
- Produces: `isProprManagedPullRequest(options: { repository: string; prNumber: number; labels: unknown; headBranch?: string | null }, deps?: MergeConflictDetectionDeps): Promise<boolean>`.

- [ ] **Step 1: Mock the epic lookup and write the failing tests**

In the test file, before the module-under-test import, add a controllable mock:
`const epicPlans = new Map<string, boolean | Error>()` keyed by `` `${repository}#${headBranch}` ``, and
`await mock.module('../packages/core/src/services/epicReviewContext.js', { namedExports: { resolveEpicPullRequestPlan: mock.fn(async (repository, pr) => { const v = epicPlans.get(`${repository}#${pr.headBranch}`); if (v instanceof Error) throw v; return v ? { draftId: 'd1', name: 'p', userId: null, contextConfig: {}, executionId: null } : null; }) } })`.
If the import graph of `mergeConflictDetector.ts` statically imports other names from that module, spread the real exports into the mock. Clear `epicPlans` and the mock's calls in `resetMocks`.
Add `headRef?: string` to `PullRequestState`, used for `head.ref` (default `'feature-branch'`). Epic branch constant: `const EPIC = '12-epic-abc123-plan-x7k'` (must satisfy `EPIC_BRANCH_PATTERN`).

Tests:
- `'an unlabelled draft epic PR held by a plan is queued'`: `epicPlans.set('test-owner/test-repo#' + EPIC, true)`, PR 42 `{ draft: true, labels: [], headRef: EPIC }` → `outcome === 'queued'`.
- `'an unlabelled PR on an epic branch no plan holds is skipped'`: no entry, same PR → `reason === 'not_propr_pull_request'`.
- `'a failed epic plan lookup treats the PR as not ProPR-managed'`: entry is `new Error('db down')` → `reason === 'not_propr_pull_request'`, and `skipReasons('warn')` is empty while `mockLoggerInstance.warn` was called once with a message containing `epic`.
- `'non-epic branches never trigger the epic plan lookup'`: PR 42 `{ labels: [] }` (head `'feature-branch'`) → `not_propr_pull_request`, lookup mock call count 0.
- `'the sweep queues a conflicted unlabelled epic PR'`: `routeGitHub({ 5: [{ draft: true, labels: [], headRef: EPIC }] })` with the plan entry set, run through `handlePushConflictDetection(createMockPushEvent(), …)` → `['queued']`.
- In the `/merge` describe: `'an unlabelled epic PR is queued'`: plan entry set, PR 42 `{ draft: true, labels: [], headRef: EPIC }` → `outcome === 'queued'`.

- [ ] **Step 2: Run and confirm the queued-epic tests fail**

Run: `node --test test/mergeConflictDetector.test.ts`
Expected: the three "queued" epic tests FAIL with `not_propr_pull_request`; the others pass.

- [ ] **Step 3: Implement** — in `isProprManagedPullRequest`, after the label checks and before the task-row lookup: when `headBranch` is set and `isEpicBranch(headBranch)`, dynamically import `../services/epicReviewContext.js` and return `true` if `resolveEpicPullRequestPlan(repository, { number: prNumber, headBranch })` is non-null; on throw, `logger.warn({ repository, pullNumber, headBranch, error }, 'Merge conflict detection: epic plan lookup failed; treating PR as not ProPR-managed')` and return `false`. If no plan holds the branch, fall through to the task-row lookup. Pass `headBranch: first.head.ref` from `maybeQueueConflictResolution` and `headBranch: pr.head.ref` from `handleMergeCommand`. Update the doc comment above `isProprManagedPullRequest` to name the epic case.

- [ ] **Step 4: Run tests, typecheck and lint**

Run: `node --test test/mergeConflictDetector.test.ts packages/core/test/mergeConflictAutoResolveAttempts.test.ts && npm run typecheck && npx eslint packages/core/src/webhook/mergeConflictAutoResolve.ts packages/core/src/webhook/mergeConflictDetector.ts test/mergeConflictDetector.test.ts`
Expected: all pass, no lint errors.

- [ ] **Step 5: Run the broader suite for touched areas**

Run: `node scripts/run-test-suite.mjs test/mergeConflictDetector.test.ts packages/core/test/mergeConflictAutoResolveAttempts.test.ts packages/core/test/mergeConflictSettings.test.ts packages/core/test/epicReviewContext.test.ts`
Expected: all units pass.

- [ ] **Step 6: Commit** — "Treat epic pull requests as ProPR-managed for conflict resolution".
