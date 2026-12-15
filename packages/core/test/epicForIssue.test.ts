import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await mkdtemp(path.join(tmpdir(), 'propr-epic-for-issue-'));
process.env.DATA_DIR = root;
process.env.DB_FILENAME = path.join(root, 'test.sqlite');

const { db, closeConnection } = await import('../src/db/connection.js');
const { findEpicForIssue } = await import('../src/services/planBaseBranchLookup.js');
await db.migrate.latest({ directory: fileURLToPath(new URL('../src/db/migrations/', import.meta.url)) });
after(async () => { await closeConnection(); await rm(root, { recursive: true, force: true }); });

const REPO = 'acme/shop';
let counter = 0;

interface PlanOptions {
  context?: unknown;
  rawContext?: string;
  queue?: boolean;
  landedAt?: string;
}

/** Inserts a plan with one issue and returns the issue number. */
async function createPlan(options: PlanOptions): Promise<number> {
  counter += 1;
  const draftId = `plan-${counter}`;
  const issueNumber = 1000 + counter;
  await db('task_drafts').insert({
    draft_id: draftId, user_id: 'u1', repository: REPO, name: 'Plan', initial_prompt: 'p', status: 'executed',
    context_config: options.rawContext ?? JSON.stringify(options.context ?? {}),
    ...(options.landedAt ? { landed_at: options.landedAt } : {}),
  });
  await db('plan_issues').insert({ draft_id: draftId, repository: REPO, issue_number: issueNumber, status: 'pending' });
  if (options.queue !== undefined) {
    const now = new Date().toISOString();
    await db('epic_execution_queues').insert({
      draft_id: draftId, execution_id: `exec-${counter}`, repository: REPO, issues: '[]',
      use_epic: options.queue, created_at: now, updated_at: now,
    });
  }
  return issueNumber;
}

test('an issue that is not in a plan has no epic', async () => {
  assert.deepEqual(await findEpicForIssue(REPO, 999999), { kind: 'none' });
});

test('a plan with an epic label and an epic queue gives the epic branch', async () => {
  const issue = await createPlan({ context: { epicLabel: 'base-12-epic-big' }, queue: true });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'epic', branch: '12-epic-big' });
});

test('a plan with an epic label and no queue gives the epic branch', async () => {
  const issue = await createPlan({ context: { epicLabel: 'base-12-epic-big' } });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'epic', branch: '12-epic-big' });
});

test('a queue that does not use an epic means no epic even with a label', async () => {
  const issue = await createPlan({ context: { epicLabel: 'base-12-epic-big' }, queue: false });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'none' });
});

test('a landed plan has no epic', async () => {
  const issue = await createPlan({ context: { epicLabel: 'base-12-epic-big' }, landedAt: new Date().toISOString() });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'none' });
});

test('an epic queue without a stored label is unknown', async () => {
  const issue = await createPlan({ context: {}, queue: true });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'unknown' });
});

test('a recorded epic pull request without a label is unknown', async () => {
  const issue = await createPlan({ context: { epicPrNumber: 31 } });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'unknown' });
});

test('a plain plan with a base branch has no epic', async () => {
  const issue = await createPlan({ context: { baseBranch: 'release-x' } });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'none' });
});

test('an unreadable context with an epic queue is unknown', async () => {
  const issue = await createPlan({ rawContext: 'not json', queue: true });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'unknown' });
});

test('an empty epic label with no queue has no epic', async () => {
  const issue = await createPlan({ context: { epicLabel: 'base-' } });
  assert.deepEqual(await findEpicForIssue(REPO, issue), { kind: 'none' });
});

test('the repository is matched regardless of case', async () => {
  const issue = await createPlan({ context: { epicLabel: 'base-12-epic-big' } });
  assert.deepEqual(await findEpicForIssue('ACME/Shop', issue), { kind: 'epic', branch: '12-epic-big' });
});
