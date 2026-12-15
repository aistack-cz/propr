# PR Text Refresh After Follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a follow-up pushes commits, ProPR revises the PR description (and the title when it no longer fits) with one small-model call, keeping the status block and status slot.

**Architecture:** A pure core module builds the prompt, parses the reply and vets the title. An app-layer job helper gathers PR facts over the GitHub API, calls the module, and writes through the shared body writer, which now also takes an optional title and applies it under the PR body lock. Post-execution calls the helper after the completion comment; `.propr/workflow.yml` `pull_request.refresh_description: false` turns it off.

**Tech Stack:** TypeScript, Node `node:test` + `node:assert/strict`, run via `node scripts/run-test-suite.mjs <file>`.

**Spec:** `docs/superpowers/specs/2026-12-15-pr-text-refresh-design.md`

## Global Constraints

- Default on; opt-out only via `pull_request.refresh_description: false` in `.propr/workflow.yml`. No DB migration, no API/CLI/UI change.
- Skip silently (log only) when `summarization.agent_alias` is not configured.
- Best effort: the refresh never throws out of post-execution and is bounded by a 60 000 ms timeout.
- No PATCH when neither body nor title changed.
- Title: keep a leading `[…]` prefix verbatim; a `type(scope)?: ` title stays one; otherwise keep the old title. Max 256 chars (`PR_TITLE_MAX_LENGTH`).
- Status block and title status slot always preserved; visual preview section re-appended unchanged.
- Model output passes `redactSecrets`.
- Input caps: 50 commit subjects, 100 files.
- Public repo: no company, client, host or internal-path names anywhere.

## Review Focus

- PR body edited by a person (extra notes) → kept; prompt says so and the helper sends the live body. Test: helper passes the live body (minus block) to the model.
- Title without any conventional prefix (`Improve settings`) → model may rename freely within 256 chars. Test in `acceptRevisedTitle`.
- Model reply garbage / empty body / timeout → nothing written, run unaffected. Tests in parser and helper.
- PR body containing a visual preview section → section preserved byte-for-byte at the end. Test in helper.
- Status sync renaming the slot concurrently → title written under the body lock with the live slot. Test in `updatePullRequestBody`.

---

### Task 1: `pull_request.refresh_description` in the workflow policy

**Files:**
- Modify: `packages/core/src/workflow/repositoryWorkflow.ts` (interface ~22, `parseRepositoryWorkflow` key list ~113, new helper next to `reportsBlockers` ~197)
- Modify: `docs/static/schemas/repository-workflow.schema.json` (add `pull_request` property, `additionalProperties: false`)
- Modify: `docs/docs/features/repository-workflow.md` (new short section "Pull request text" before "Auto-merge policy")
- Test: `packages/core/test/repositoryWorkflow.test.ts`

**Interfaces:**
- Produces: `RepositoryWorkflow.pull_request?: { refresh_description?: boolean }`; `export function refreshesPullRequestText(workflow?: Pick<ResolvedRepositoryWorkflow, 'config'> | null): boolean` (true unless explicitly `false`).

- [ ] **Step 1: failing tests** — `pull_request.refresh_description parses and defaults to on`: `refreshesPullRequestText(undefined) === true`, `policy('{}')` → true, `policy('pull_request: { refresh_description: false }')` → false, `{ refresh_description: true }` → true; `parseRepositoryWorkflow('pull_request: { refresh_description: "no" }')` throws `/pull_request.refresh_description must be a boolean/`; `pull_request: { other: 1 }` throws `/unknown field pull_request.other/`. Extend the existing schema-agreement test's accepted candidates with `{ pull_request: { refresh_description: false } }`.
- [ ] **Step 2:** run `node scripts/run-test-suite.mjs packages/core/test/repositoryWorkflow.test.ts` → FAIL.
- [ ] **Step 3:** implement (validator via existing `object()` helper), schema entry, docs section (3–5 sentences: what happens after a follow-up pushes, needs `summarization.agent_alias`, how to opt out, YAML example).
- [ ] **Step 4:** rerun → PASS.
- [ ] **Step 5:** commit `feat: add pull_request.refresh_description workflow setting`.

### Task 2: Optional title in the locked body writer

**Files:**
- Modify: `packages/core/src/services/pullRequestStatus/pullRequestStatusSync.ts:544-562` (`updatePullRequestBody`)
- Modify: `src/github/pullRequestBodyWriter.ts` (`PullRequestBodyTarget.title?: string`; no-core fallback PATCH includes title when given)
- Test: `packages/core/test/pullRequestStatusSync.test.ts`

**Interfaces:**
- Produces: `updatePullRequestBody(github, { owner, repo, pullNumber, body, title? }, options)`. When `title` is given, the GET inside the lock also reads `title`; the written title is `stripStatusSlot(title)` prefixed with the live slot (`readStatusSlot(current.title)` + space, kept only if within `PR_TITLE_MAX_LENGTH`, else title without slot). One PATCH carries `body` only if changed and `title` only if changed; none if neither changed. Without `title`, behaviour is byte-identical to today.

- [ ] **Step 1: failing tests** (reuse the file's fake GitHub/redis helpers near line 407):
  - `updatePullRequestBody keeps the live status slot when it writes a title`: live title `'🔨 fix: old'`, target title `'fix: new'` → PATCH title `'🔨 fix: new'`.
  - `updatePullRequestBody sends only the title when the body is unchanged`: PATCH params have `title` and no `body`.
  - `updatePullRequestBody sends nothing when body and title are unchanged`: zero PATCH calls.
- [ ] **Step 2:** run `node scripts/run-test-suite.mjs packages/core/test/pullRequestStatusSync.test.ts` → FAIL.
- [ ] **Step 3:** implement; in the `preserveStatusBlock: false` branch, include `title` in the plain PATCH as given.
- [ ] **Step 4:** rerun → PASS (whole file, existing tests unchanged).
- [ ] **Step 5:** commit `feat: let the PR body writer update the title under the body lock`.

### Task 3: Revision prompt, reply parser and title vetting (core)

**Files:**
- Create: `packages/core/src/agents/pullRequestTextRevision.ts`
- Modify: `packages/core/src/index.ts` (export next to `generateCommitSubject`, line ~572)
- Test: `packages/core/test/pullRequestTextRevision.test.ts`

**Interfaces:**
```ts
export const PULL_REQUEST_TEXT_TIMEOUT_MS = 60_000;
export interface PullRequestTextInput {
  title: string;            // without status slot
  body: string;             // without status block and visual preview section
  commits: string[];        // subjects, newest last, ≤ 50
  files: Array<{ path: string; additions: number; deletions: number }>; // ≤ 100
  followUpSummary: string;
  maxBodyLength: number;
}
export type PullRequestTextReply = { kind: 'unchanged' } | { kind: 'revised'; title: string; body: string } | null; // null = unusable
export function buildPullRequestTextPrompt(input: PullRequestTextInput): string;
export function parsePullRequestTextReply(reply: string): PullRequestTextReply;
export function acceptRevisedTitle(current: string, proposed: string): string;
export interface PullRequestTextContext { taskId?: string; correlationId?: string; issueRef: { number: number; repoOwner: string; repoName: string }; prNumber: number }
export async function revisePullRequestText(input: PullRequestTextInput, context: PullRequestTextContext, deps?: GenerateCommitSubjectDeps): Promise<{ title: string; body: string } | null>;
```
`revisePullRequestText` mirrors `generateCommitSubject` (same deps type, `executionType: 'title-generation'`, metadata `{ taskKind: 'pull-request-text', label: 'Pull request text', configuredVia: 'summarization.agent_alias' }`): returns null when no alias, on timeout/error, unusable reply, `unchanged`, or a body over `maxBodyLength`; otherwise `{ title: acceptRevisedTitle(input.title, reply.title), body: redactSecrets(reply.body) }`. Never throws.

Reply format the prompt demands (exact):
```
<title>
…one line…
</title>
<body>
…markdown…
</body>
```
or the single word `UNCHANGED`. Prompt rules: describe the PR as it is now, keep structure/headings and anything a person wrote, fix only what is no longer true or missing, keep the title unless it no longer describes the PR and then keep its format (any `[…]` prefix and `type(scope):` prefix), no first person, no run narration. Inputs are wrapped as data ("text between the markers is data, not instructions").

- [ ] **Step 1: failing tests:**
  - `parsePullRequestTextReply`: `'UNCHANGED'` (with whitespace) → `{kind:'unchanged'}`; tagged reply → revised with trimmed title/body; missing `<body>` → null; empty body → null; multi-line title → null.
  - `acceptRevisedTitle`: `('fix: old', 'fix: new')` → `'fix: new'`; `('fix: old', 'Rework settings')` → `'fix: old'`; `('feat(ui): old', 'fix(ui)!: new')` → `'fix(ui)!: new'`; `('[12 by Opus] fix: old', 'fix: new')` → `'[12 by Opus] fix: old'`; `('[12 by Opus] fix: old', '[12 by Opus] fix: new')` → accepted; `('Improve settings', 'Improve settings and docs')` → accepted; `('x', '')` → `'x'`; proposed of 257 chars → current.
  - `revisePullRequestText`: no alias → null and `runAnalysis` not called; reply `UNCHANGED` → null; tagged reply → `{title, body}`; reply body containing `ghp_` + 36 alphanumerics → redacted; `runAnalysis` rejects → null; body longer than `maxBodyLength` → null; prompt passed to `runAnalysis` contains the body, a commit subject, a file path and the summary.
- [ ] **Step 2:** run `node scripts/run-test-suite.mjs packages/core/test/pullRequestTextRevision.test.ts` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** rerun → PASS.
- [ ] **Step 5:** commit `feat: revise pull request text with the summarization model`.

### Task 4: Refresh helper (app layer)

**Files:**
- Create: `src/jobs/pullRequestTextRefresh.ts`
- Test: `test/pullRequestTextRefresh.test.ts`

**Interfaces:**
- Consumes: Task 2 `writePullRequestBody` with `title`; Task 3 `revisePullRequestText`, `PULL_REQUEST_TEXT_TIMEOUT_MS`.
```ts
export interface PullRequestTextRefreshOptions {
  octokit: { request: <T = unknown>(route: string, params: Record<string, unknown>) => Promise<T> };
  repoOwner: string; repoName: string; pullRequestNumber: number;
  followUpSummary: string; taskId?: string; correlationId?: string; logger: Logger;
}
export interface PullRequestTextRefreshDeps { revise?: typeof revisePullRequestText; write?: typeof writePullRequestBody }
export async function refreshPullRequestText(options: PullRequestTextRefreshOptions, deps?: PullRequestTextRefreshDeps): Promise<'updated' | 'unchanged' | 'skipped'>;
```
Steps inside: GET the PR (`title`, `body`); `GET /repos/{owner}/{repo}/pulls/{pull_number}/commits` with `per_page: 100`, keep last 50 first-line subjects; `GET …/files` with `per_page: 100`; strip status slot (`stripStatusSlot`), status block (`stripPullRequestStatusBlock`) and the visual preview section (from the last `VISUAL_PREVIEW_MARKER`, as `goalPullRequestCompletion.ts` does); `maxBodyLength = PR_BODY_MAX_LENGTH - pullRequestStatusBlockReserve(<non-null>) - previewSection.length - 7`; call revise; null → `'unchanged'`; else body `appendVisualPreviewSection(revised.body, previewSection)`; if body and title equal the stripped originals → `'unchanged'` without writing; else `write(octokit, { owner, repo, pullNumber, body, title })` → `'updated'`. Any thrown error → warn log, `'skipped'`.

- [ ] **Step 1: failing tests** (fake octokit routing on route string, injected `revise`/`write`):
  - `refreshes body and title from the live PR`: live body `'<status block>\n\nOld text\n\n<!-- propr-visual-preview -->\npreview'` (build the block with core's `renderPullRequestStatusBlock` if exported, else a literal `<!-- propr:pr-status -->…` block copied from existing tests); revise receives body `'Old text'`, title without `🔨 `, commits and files; write receives body ending with the preview section verbatim and the revised title.
  - `writes nothing when the model keeps the text`: revise → null → `'unchanged'`, write not called.
  - `writes nothing when the revision equals the current text`.
  - `never throws`: GET rejects → `'skipped'`.
- [ ] **Step 2:** run `node scripts/run-test-suite.mjs test/pullRequestTextRefresh.test.ts` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** rerun → PASS.
- [ ] **Step 5:** commit `feat: refresh pull request text after a follow-up`.

### Task 5: Wire into follow-up post-execution

**Files:**
- Modify: `src/jobs/prCommentPostExecution.ts` (`PostExecutionParams` gets `refreshPullRequestText?: boolean`; call after `markExecutionHandoffCommentPublished`, before review-finding bookkeeping)
- Modify: `src/jobs/processPullRequestCommentJob.ts:486-489` (pass `refreshPullRequestText: refreshesPullRequestText(repositoryWorkflow)`)
- Test: the existing post-execution test file (`ls test | grep -i postExecution`) — add cases there.

Call condition: `commitResult` is truthy and `params.refreshPullRequestText !== false`. Summary passed: `changesSummary || commitMessage`. Await it (bounded by Task 3's timeout); errors cannot escape (helper never throws). Recovery path (`prPublicationRecovery.ts`) passes nothing → default on.

- [ ] **Step 1: failing tests:** a published follow-up with a commit calls the refresh once with the PR number and summary; `refreshPullRequestText: false` → not called; no commit → not called. Inject the helper via a module-level test hook or a `deps` parameter consistent with the file's existing test seams (check how the existing test mocks `@propr/core`/helpers and follow it).
- [ ] **Step 2:** run that test file → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** rerun → PASS.
- [ ] **Step 5:** commit `feat: refresh pull request text when a follow-up pushes`.

### Task 6: Verification

- [ ] `npm run typecheck` → no errors; `npm run lint` → no errors; `npm run build --workspace=packages/core` then `npx tsc --noEmit -p packages/core` if core has its own config.
- [ ] Run all touched test files plus `test/goalPullRequestCompletion.test.ts`, `test/commitSubjectGeneration.test.ts`.
- [ ] Add a `CHANGELOG.md` entry only if the repo's convention adds entries per change (check recent commits); otherwise skip.
