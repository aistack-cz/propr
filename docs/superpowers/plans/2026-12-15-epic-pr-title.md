# Epic PR title Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Epic PRs are created with `feat: <plan name>` (or the repository's `## epic_title` template), and ProPR recognises epic PRs by their head branch.

**Architecture:** `@propr/shared` learns an `epic_title` template section and a `plan_name` placeholder. A new core module `services/epicPRTitle.ts` reads `.propr/pr-template.md` at the epic PR's target branch and renders the title, falling back to a default. Both epic PR creation sites call it. `planIssueTracking` recognises epic PRs by head branch or legacy title.

**Tech Stack:** TypeScript, node:test (`npx tsx --test`), Octokit request API.

**Spec:** `docs/superpowers/specs/2026-12-15-epic-pr-title-design.md`

## Global Constraints

- Default epic title: plan name as is when it already starts with a commit-format header, else `feat: <plan name>`.
- Commit-format header regex: `^[a-z]+(\([^)\s]+\))?!?: \S`.
- Title creation never fails because of the template: any read/parse/render error or empty render → default title.
- Recognition: `isEpicBranch(head.ref)` OR title starts with `[Epic]` after the status slot.
- Epic tracking issue title stays `[Epic] <plan name>`.
- Commit subjects in upstream style (sentence case, imperative, no type prefix); end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No company, client, machine or internal path names anywhere.

## Review Focus

- Template exists but has no `epic_title` section (only `## title`): epic title must be the default, not the ordinary `title` render.
- `## epic_title` present but empty / renders to whitespace: default title.
- Plan name already `fix(api): x` or `feat!: x`: not double-prefixed.
- Target branch template read fails (404, 403, non-UTF-8): default title, PR still created.
- `plan_name` in an ordinary PR template section renders empty and is not reported as an unknown placeholder.

---

### Task 1: Shared template knows `epic_title` and `{{plan_name}}`

**Files:**
- Modify: `packages/shared/src/prTemplate.ts` (sections list ~27-34, placeholders ~36-50, `composePrTitle` ~400)
- Test: `packages/shared/test/prTemplate.test.ts`

**Interfaces:**
- Produces: `PR_TEMPLATE_SECTIONS` includes `'epic_title'` (after `'title'`); `PrTemplateBodySection` excludes both `'title'` and `'epic_title'`; `PR_TEMPLATE_PLACEHOLDERS.plan_name = 'Name of the epic plan (epic pull request titles only; empty elsewhere)'`; `composePrTitle(defaultTitle, template, values, redact?, section: 'title' | 'epic_title' = 'title'): string`.

- [ ] **Step 1: Failing tests** in `packages/shared/test/prTemplate.test.ts` (add `plan_name: ''` to the shared `values` fixture):
  - `epic_title is a section of its own and never part of the body`: `parsePrTemplate('## epic_title\nfeat: {{plan_name}}\n')` has no problems and `sections.epic_title === 'feat: {{plan_name}}'` (trimmed as the parser does); `PR_TEMPLATE_BODY_SECTIONS` does not include `'epic_title'`; `composePrBody(pieces, thatTemplate, values)` equals `defaultPrBody(pieces)`.
  - `composePrTitle renders the epic_title section`: with `{...values, plan_name: 'Plugin system'}` and template `## title\n{{issue_title}}\n## epic_title\nfeat: {{plan_name}}`, `composePrTitle('D', t, v, undefined, 'epic_title') === 'feat: Plugin system'` and the default section still gives `'Fix login'`.
  - `composePrTitle without an epic_title section keeps the default`: template with only `## title` → `composePrTitle('D', t, v, undefined, 'epic_title') === 'D'`.
- [ ] **Step 2:** `npm run build -w @propr/shared && npx tsx --test packages/shared/test/prTemplate.test.ts` → the new tests FAIL.
- [ ] **Step 3:** Implement the interface above. `composePrTitle` reads `template?.sections[section]`.
- [ ] **Step 4:** Same command → PASS (existing tests too; fix any section-list snapshot such as the scaffold test).
- [ ] **Step 5:** `npm run typecheck -w @propr/shared`; commit `Add an epic_title section and plan_name placeholder to PR templates`.

### Task 2: Core renders the epic PR title

**Files:**
- Modify: `packages/core/src/workflow/prTemplate.ts` (`PrTemplateValueInput.planName?: string`, `plan_name` value, whitespace-collapsed like `issue_title`)
- Create: `packages/core/src/services/epicPRTitle.ts`
- Test: `packages/core/test/epicPRTitle.test.ts`

**Interfaces:**
- Consumes: Task 1 `composePrTitle(..., 'epic_title')`, `parsePrTemplate`, `PR_TEMPLATE_PATH`, `PR_TEMPLATE_MAX_BYTES`.
- Produces:
  - `defaultEpicPRTitle(planName: string): string`
  - `resolveEpicPRTitle(octokit: Pick<OctokitLike, 'request'>, input: { owner: string; repo: string; targetBranch: string; planName: string; branch: string }): Promise<string>`. Reads `GET /repos/{owner}/{repo}/contents/{path}` with `path = PR_TEMPLATE_PATH`, `ref = targetBranch`; base64 → UTF-8 (fatal decoder); over `PR_TEMPLATE_MAX_BYTES` counts as error; renders with `buildPrTemplateValues({ planName, branch, repository: owner/repo })` and `redactSecrets`. Any thrown error: `logger.debug` and return the default.

- [ ] **Step 1: Failing tests** in `packages/core/test/epicPRTitle.test.ts`, with a fake octokit returning `{ data: { type: 'file', encoding: 'base64', content: base64(text) } }` or throwing `{ status: 404 }`:
  - `defaultEpicPRTitle prefixes feat`: `'Plugin system'` → `'feat: Plugin system'`.
  - `defaultEpicPRTitle keeps a commit-format plan name`: `'fix(api): retry'`, `'feat!: drop v1'`, `'chore: tidy'` unchanged; `'Fix: x'` (capital) → `'feat: Fix: x'`.
  - `the epic_title section shapes the title`: template `## epic_title\n[Epic] {{plan_name}}` → `'[Epic] Plugin system'`; the request was made with `ref: 'main'` and path `.propr/pr-template.md`.
  - `a template without epic_title keeps the default`: `## title\n{{issue_title}}` → `'feat: Plugin system'`.
  - `an empty epic_title keeps the default`: `## epic_title\n\n` → default.
  - `a missing or unreadable template keeps the default`: 404 → default; 403 → default; non-UTF-8 bytes → default.
- [ ] **Step 2:** `npm run build -w @propr/shared && npx tsx --test packages/core/test/epicPRTitle.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `epicPRTitle.ts` and the `planName` value.
- [ ] **Step 4:** Same command → PASS; also run `packages/core/test/prTemplate.test.ts`.
- [ ] **Step 5:** Commit `Render epic pull request titles from the repository template`.

### Task 3: Both creation sites use the new title

**Files:**
- Modify: `packages/core/src/services/epicPRService.ts:301` (`ensureEpicPR`; target branch is `baseBranch`, head is `branchName`)
- Modify: `packages/core/src/webhook/epicPRHandler.ts:471,476` (`createEpicPR`; target branch is `targetBranch`, head is `baseBranch`; without plan details use `baseBranch` as the plan name)
- Modify: doc comment examples in `packages/shared/src/prTitleStatusSlot.ts:17-19` (`[Epic] Plugin system` → `feat: Plugin system`)
- Test: existing `packages/core/test/epicPRFinalization.test.ts` / any test asserting `[Epic] ` titles from these two functions

**Interfaces:**
- Consumes: Task 2 `resolveEpicPRTitle`.

- [ ] **Step 1:** `grep -rn "\[Epic\]" packages/core/test` and identify tests asserting titles created by `ensureEpicPR` / `createEpicPR`. Change their expectations to `feat: <plan>` (their fake octokit returns 404 for the contents route, or add that), and add one assertion that a repository `## epic_title` reaches the created PR in the test that covers `ensureEpicPR`.
- [ ] **Step 2:** Run those tests → FAIL.
- [ ] **Step 3:** Replace the hard-coded titles with `await resolveEpicPRTitle(octokit, {...})`.
- [ ] **Step 4:** Run those tests plus `epicPRCreationStatus.test.ts` → PASS.
- [ ] **Step 5:** Commit `Title epic pull requests in the repository's convention`.

### Task 4: Recognise epic PRs by their branch

**Files:**
- Modify: `packages/core/src/webhook/planIssueTracking.ts:22-25, 331`
- Test: `packages/core/test/pullRequestStatusTitle.test.ts` (next to the existing `isEpicPullRequestTitle` test, ~427)

**Interfaces:**
- Produces: `isEpicPullRequest(pullRequest: { title?: string | null; head?: { ref?: string | null } | null }): boolean` — `isEpicBranch(head.ref)` or `isEpicPullRequestTitle(title)`. `isEpicPullRequestTitle` stays exported.

- [ ] **Step 1: Failing test** `epic pull requests are recognised by branch, or by the legacy title`: `{ title: 'feat: Plan', head: { ref: '800-epic-plan-branch-x7y' } }` → true; `{ title: '◔ 1/5 [Epic] Plan', head: { ref: 'some-branch' } }` → true; `{ title: 'feat: Plan', head: { ref: '42-fix-login' } }` → false; `{ title: null, head: null }` → false.
- [ ] **Step 2:** Run `npx tsx --test packages/core/test/pullRequestStatusTitle.test.ts` → FAIL.
- [ ] **Step 3:** Implement; line 331 calls `isEpicPullRequest(payload.pull_request)`.
- [ ] **Step 4:** Same test plus `pullRequestStatusEpicSync.test.ts`, `durablePlanIssueTracking.test.ts` → PASS.
- [ ] **Step 5:** Commit `Recognise epic pull requests by their branch`.

### Task 5: Docs and full verification

**Files:**
- Modify: `docs/docs/features/pr-templates.md` (sections table: `epic_title` row, default `feat: <plan name>`, or the plan name when it is already `<type>: …`; placeholders table: `{{plan_name}}`; one example `## epic_title\n[Epic] {{plan_name}}` for the previous title)
- Modify: `docs/docs/features/` page that describes epic PR titles, if any (`grep -rn "\[Epic\]" docs/docs`)

- [ ] **Step 1:** Edit docs.
- [ ] **Step 2:** `npm run build -w @propr/shared && npm run build -w @propr/core`, `npm run typecheck`, `npm run typecheck -w @propr/core`, `npm run lint -w @propr/core`, `npm run lint` → clean.
- [ ] **Step 3:** `node scripts/run-test-suite.mjs` on all touched test files plus `packages/cli` tests mentioning `PR_TEMPLATE_SECTIONS` / repoValidate → PASS.
- [ ] **Step 4:** Commit `Document the epic_title template section`.
