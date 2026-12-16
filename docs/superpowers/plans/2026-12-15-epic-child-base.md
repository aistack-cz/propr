# Epic child base branch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An issue that belongs to an epic is always dispatched on the epic branch; when that branch is unknown and the issue has no `base-*` label, it is held with a notice.

**Architecture:** A DB lookup `findEpicForIssue` beside `findPlanBaseBranchForIssue` classifies the issue's plan. The dispatcher's `resolveDispatchTargets` consults it (through a new injectable dep `epicForIssue`) before falling back to labels / plan base.

**Tech Stack:** TypeScript, knex (SQLite), node:test via tsx.

**Spec:** `docs/superpowers/specs/2026-12-15-epic-child-base-design.md`

## Global Constraints
- No new setting, no migration.
- Code, comments, tests and commits stay generic: no company, client, host or internal path names.
- Commit messages: conventional style (`feat:`, `test:`, `docs:`), ending with the `Co-Authored-By` trailer.

## Review Focus
- Plan run with `use_epic = false` whose `context_config` still holds an `epicLabel`: not an epic child (queue decides over stored label). Tested in Task 1.
- Landed plan (`landed_at` set) with an `epicLabel`: not an epic child, so a late re-run is not sent to a merged epic branch. Tested in Task 1.
- Malformed `context_config` (invalid JSON) or `epicLabel` equal to `base-`: treated as "no stored label", never a crash. Tested in Task 1.
- Epic child carrying a different `base-*` label (e.g. `base-main`): epic branch wins, single child job. Tested in Task 2.
- Durable route (`issueRef.durableRouteLabels`) path: the epic lookup still applies since it does not read labels. Covered because routing labels feed the same function; no extra test.

---

### Task 1: `findEpicForIssue` lookup

**Files:**
- Modify: `packages/core/src/services/planBaseBranchLookup.ts` (already exported from `packages/core/src/index.ts:814`)
- Test: `packages/core/test/epicForIssue.test.ts` (new; DB setup copied from `packages/api/test/planBaseBranchStart.test.ts:1-10,47-50`: temp `DATA_DIR`/`DB_FILENAME`, import `@propr/core` or the core source, `db.migrate.latest`, close in `after`)

**Interfaces:**
- Produces:
  ```ts
  export type IssueEpic =
    | { kind: 'none' }
    | { kind: 'epic'; branch: string }
    | { kind: 'unknown' };
  export async function findEpicForIssue(repository: string, issueNumber: number, database?: Database): Promise<IssueEpic>;
  ```

Rules (in order): no `plan_issues` row (match `repository`, `issue_number`) → none; draft missing or `landed_at` set → none; if an `epic_execution_queues` row exists for the draft and `use_epic` is false → none; stored label = `context_config.epicLabel` when it is a string starting with `base-` and longer than 5 → `{ kind: 'epic', branch: label.slice(5) }`; else if queue exists with `use_epic` true, or `storedEpicPrNumber(context) !== null` (from `planLanding.ts`) → unknown; else none. Parse `context_config` tolerantly (invalid JSON → `{}`).

- [ ] **Step 1: Write failing tests** in `epicForIssue.test.ts`, one `test` per case, inserting `task_drafts` (fields as in planBaseBranchStart.test.ts:136) / `plan_issues` / `epic_execution_queues` (required: `draft_id, execution_id, repository, issues ('[]'), created_at, updated_at`, plus `use_epic`):
  - not in a plan → `{ kind: 'none' }`
  - plan with `epicLabel: 'base-12-epic-big'`, queue `use_epic: true` → `{ kind: 'epic', branch: '12-epic-big' }`
  - plan with `epicLabel`, no queue → `{ kind: 'epic', branch: '12-epic-big' }`
  - plan with `epicLabel`, queue `use_epic: false` → none
  - plan with `epicLabel`, `landed_at` set → none
  - queue `use_epic: true`, no label → unknown
  - no queue, `epicPrNumber: 31`, no label → unknown
  - plain plan (`{ baseBranch: 'release-x' }`), no queue → none
  - `context_config: 'not json'` with queue `use_epic: true` → unknown; `epicLabel: 'base-'` with no queue → none
- [ ] **Step 2: Run** `npx tsx --test packages/core/test/epicForIssue.test.ts` → FAIL (`findEpicForIssue` not exported)
- [ ] **Step 3: Implement** `findEpicForIssue` in `planBaseBranchLookup.ts` per the rules above.
- [ ] **Step 4: Run** the same command → PASS
- [ ] **Step 5: Commit** `feat: find the epic an issue belongs to`

### Task 2: dispatcher uses the epic branch, holds when unknown

**Files:**
- Modify: `src/jobs/issueJobDispatcher.ts` (deps interface ~line 106, defaults ~line 158, `resolveDispatchTargets` ~194-209)
- Modify: `src/jobs/issueDispatchFailure.ts` (`handleDispatchFailure`: hold path)
- Test: `test/issueJobDispatcher.handleDispatch.test.ts` (extend; reuse `dispatcherFixture`, `parentJob`)

**Interfaces:**
- Consumes: `findEpicForIssue`, `IssueEpic` from `@propr/core` (Task 1).
- Produces: `DispatcherDeps.epicForIssue?: (repository: string, issueNumber: number) => Promise<IssueEpic>` (default `findEpicForIssue`); `export class EpicBranchUnknownError extends Error` in `issueDispatchFailure.ts` (name `'EpicBranchUnknownError'`).

Behaviour in `resolveDispatchTargets`: `epic = await deps.epicForIssue?.(repository, issueNumber) ?? { kind: 'none' }`.
- `epic`: `basesToProcess = [{ branch: epic.branch, label: 'base-' + epic.branch }]`; if the issue has other `base-*` labels, `correlatedLogger.warn` with them, "Epic child issue: ignoring base labels that are not its epic branch".
- `unknown` and no `base-*` label: throw `EpicBranchUnknownError`, message (exact copy): ``This issue belongs to an epic, but ProPR cannot tell which branch the epic uses, so it was not started. Add the epic's `base-<branch>` label to this issue, then add the trigger label again.``
- otherwise: unchanged.
In `handleDispatchFailure`: treat `EpicBranchUnknownError` like `UnknownAgentAliasError` (publish the repeated notice with `kind: 'epic-branch'`, `scope: 'dispatch'`, `fingerprint: String(issueRef.number)`, record failure, throw `UnrecoverableError`). Check `publishRepeatedNotice`'s `kind` type in `src/jobs/repeatedNoticeComment.ts` and extend the union if it is closed.

- [ ] **Step 1: Write failing tests** (each sets `deps.epicForIssue`):
  - epic child without base label (labels `AI`, `llm-codex-gpt55`), `epicForIssue → { kind: 'epic', branch: '12-epic-big' }`, `planBaseBranch → 'release-x'` → one child, `baseBranch === '12-epic-big'`, `baseLabel === 'base-12-epic-big'`.
  - epic child with `base-develop` (default fixture labels) and epic `12-epic-big` → exactly one child on `12-epic-big`.
  - unknown epic, no base label → `rejects` with `{ name: 'UnrecoverableError' }`, `issueQueue.add` not called, exactly one `POST` whose body's first line equals the message above (octokit mock: return `{ data: [] }` for `/comments` GETs, as in `test/issueJobMultiModelSiblings.test.ts:276-283`).
  - unknown epic, `base-develop` label → dispatched on `develop`.
  - `epicForIssue → none` keeps the existing test's results (existing test stays green).
- [ ] **Step 2: Run** `npx tsx --experimental-test-module-mocks --test test/issueJobDispatcher.handleDispatch.test.ts` → new tests FAIL
- [ ] **Step 3: Implement** the deps entry, `resolveDispatchTargets` branch, error class and failure handling.
- [ ] **Step 4: Run** the test file, plus `test/issueJobMultiModelSiblings.test.ts` → PASS
- [ ] **Step 5: Verify** `npm run typecheck` and `npm run lint` (and `npx eslint packages/core/src/services/planBaseBranchLookup.ts`) → clean
- [ ] **Step 6: Commit** `feat: run epic child issues on their epic branch`
