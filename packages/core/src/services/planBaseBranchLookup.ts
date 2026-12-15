import { db as defaultDb } from '../db/connection.js';
import { planBaseBranchFromConfig } from './planBaseBranch.js';
import { parseContext, storedEpicPrNumber } from './taskPlanning/planLanding.js';

type Database = typeof defaultDb;

/**
 * The base branch set on the plan an issue belongs to, looked up through
 * `plan_issues` by repository and issue number. Null when the issue is not
 * part of a plan or the plan sets no base branch. Read failures propagate.
 */
export async function findPlanBaseBranchForIssue(
  repository: string, issueNumber: number, database: Database = defaultDb,
): Promise<string | null> {
  const planIssue = await database('plan_issues').where({ repository, issue_number: issueNumber }).first();
  const draftId = (planIssue as { draft_id?: string } | undefined)?.draft_id;
  if (!draftId) return null;
  const draft = await database('task_drafts').where({ draft_id: draftId }).first();
  return planBaseBranchFromConfig((draft as { context_config?: unknown } | undefined)?.context_config);
}

/**
 * The base branch set on the plan an epic branch belongs to. Epic branches
 * are named after the plan's first issue (`{id}-epic-...`), which locates
 * the plan. Null when there is no plan or it sets no base branch.
 */
export async function findPlanBaseBranchForEpicBranch(
  repository: string, epicBranch: string, database: Database = defaultDb,
): Promise<string | null> {
  const match = /^(\d+)-epic-/.exec(epicBranch);
  if (!match) return null;
  return findPlanBaseBranchForIssue(repository, parseInt(match[1], 10), database);
}

/**
 * Whether an issue is a child of an epic: `none` (not part of one), `epic` with the epic
 * branch, or `unknown` when the plan uses an epic but its branch is not recorded.
 */
export type IssueEpic =
  | { kind: 'none' }
  | { kind: 'epic'; branch: string }
  | { kind: 'unknown' };

/**
 * The epic the plan of an issue works on. An unlanded plan stores its epic branch as the
 * `base-<branch>` label in `context_config.epicLabel`. A plan with an epic queue or a recorded
 * epic pull request but no usable label is `unknown`. A queue that does not use an epic means
 * no epic. Read failures propagate.
 */
export async function findEpicForIssue(
  repository: string, issueNumber: number, database: Database = defaultDb,
): Promise<IssueEpic> {
  const planIssue = await database('plan_issues').where({ repository, issue_number: issueNumber }).first();
  const draftId = (planIssue as { draft_id?: string } | undefined)?.draft_id;
  if (!draftId) return { kind: 'none' };
  const draft = await database('task_drafts').where({ draft_id: draftId }).first() as
    { context_config?: unknown; landed_at?: unknown } | undefined;
  if (!draft || draft.landed_at) return { kind: 'none' };
  const queue = await database('epic_execution_queues').where({ draft_id: draftId }).first() as
    { use_epic?: unknown } | undefined;
  if (queue && !queue.use_epic) return { kind: 'none' };
  const context = parseContext(draft.context_config);
  const label = context.epicLabel;
  if (typeof label === 'string' && label.startsWith('base-') && label.length > 5) {
    return { kind: 'epic', branch: label.slice(5) };
  }
  if (queue || storedEpicPrNumber(context) !== null) return { kind: 'unknown' };
  return { kind: 'none' };
}
