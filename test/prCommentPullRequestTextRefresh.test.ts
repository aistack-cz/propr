import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

/**
 * A follow-up that pushes commits revises the pull request text: once, last,
 * after the review findings are processed, the task is completed and its
 * commit hash saved. Opting out, or a run without a commit, leaves it alone.
 */

const noOp = async () => undefined;
let nextCommit: { commitHash: string; filesChanged: string[] } | null = null;
const events: string[] = [];
const refreshCalls: Array<Record<string, unknown>> = [];
let refreshFailure: Error | null = null;

await mock.module('@propr/core', {
    namedExports: {
        commitChanges: async () => (nextCommit ? { ...nextCommit } : null),
        cleanupPreparedVisualPreviewEvidence: noOp,
        prepareVisualPreviewEvidence: async () => ({ evidence: { assets: [], toolSuggestions: [] } }),
        loadRepositoryVisualPreviewSettings: async () => ({ enabled: false, types: [] }),
        appendVisualPreviewSection: (body: string) => body,
        renderVisualPreviewSection: () => '',
        renderVisualPreviewUploadFailureSection: () => '',
        resolveAgentTerminationReason: () => undefined,
        describeAgentTermination: () => '',
        sanitizeAgentReport: (value: string | null | undefined) => value ?? '',
        getAuthenticatedOctokit: noOp,
        db: () => ({ where: () => ({ update: async () => { events.push('commit-hash-saved'); return 1; } }) }),
        TaskStates: { PROCESSING: 'processing', COMPLETED: 'completed', FAILED: 'failed', CANCELLED: 'cancelled' },
        VISUAL_PREVIEW_SLOT: '<!-- slot -->',
        AI_COMMIT_AUTHOR: { name: 'ProPR AI', email: 'ai@propr.dev' },
    },
});
for (const [name, namedExports] of Object.entries({
    prCompletionComment: { buildCompletionComment: async () => 'Follow-up done' },
    prCommentJobUtils: { buildCommitMessage: () => 'fix: the commit message' },
    reviewCommentGatherer: { markReviewFindingsProcessed: async () => { events.push('review-findings'); } },
    reviewFindingSelector: { selectedReviewFeedbackIds: () => ({ findingIds: [], suggestionIds: [] }) },
    ultrafixJobHelpers: { resolveUltrafixHistoryMeta: async () => ({}) },
    prContinuation: { savePublicationCheckpoint: noOp },
    pushSalvageTimeline: { recordPushSalvageEvent: () => noOp },
    notificationRecap: { buildWorkNotificationRecap: () => '', fullNotificationSummary: () => undefined },
    prCommentAutoAssignment: { autoAssignFollowUpPullRequest: noOp },
    prCommentHandoffIntegration: {
        markExecutionHandoffCommitted: noOp,
        markExecutionHandoffPushed: noOp,
        markExecutionHandoffCommentPublished: async () => { events.push('comment-published'); },
    },
    pullRequestTextRefresh: {
        refreshPullRequestText: async (options: Record<string, unknown>) => {
            events.push('refresh');
            refreshCalls.push(options);
            if (refreshFailure) throw refreshFailure;
            return 'updated';
        },
    },
})) {
    await mock.module(`../src/jobs/${name}.js`, { namedExports });
}
await mock.module('../src/github/visualPreviewAttachments.js', {
    namedExports: { isVisualPreviewUploadAuthenticationError: () => false, publishPullRequestCommentVisualPreviews: noOp },
});

const { handlePostExecution } = await import('../src/jobs/prCommentPostExecution.js');

const errorLogs: Array<Record<string, unknown>> = [];
const logger = { info() {}, warn() {}, error(fields: Record<string, unknown>) { errorLogs.push(fields); }, debug() {} };
const octokit = {
    async request(route: string, parameters: Record<string, unknown>) {
        if (route.startsWith('PATCH ')) return { data: { id: parameters.comment_id, html_url: 'https://example.test/comment/900', body: parameters.body } };
        throw new Error(`Unexpected request: ${route}`);
    },
};

interface RunOptions {
    refreshPullRequestText?: boolean;
    summarySelection?: 'none';
    correlationId?: string;
    continuation?: { continuation_pr: number | null; base_branch: string; branch_name: string };
    reviewComments?: unknown[];
    recoveredCompletion?: Record<string, unknown>;
}

const pushedCompletions: Array<Record<string, unknown>> = [];

async function runFollowUp(options: RunOptions = {}): Promise<void> {
    await handlePostExecution({
        state: {
            octokit, worktreeInfo: { worktreePath: '/worktree', branchName: 'feature' }, authorsText: '@alice',
            unprocessedComments: [{ id: 11, body: 'please fix the widget', author: 'alice' }],
            claudeResult: { success: true, summary: 'Fixed the widget', summarySelection: options.summarySelection },
            startingWorkComment: { data: { id: 900, html_url: '' } },
            followupHandoff: null,
        },
        job: { data: { commandMode: 'default', correlationId: options.correlationId } },
        taskId: 'task-7',
        stateManager: { async getTaskState() { return null; }, async updateTaskState(_id: string, state: string) { events.push(`task-${state}`); return undefined; } },
        context: {
            pullRequestNumber: 7, repoOwner: 'acme', repoName: 'widgets',
            publication: {
                status: '', baseRef: 'main', continuation: options.continuation,
                push: async (_path: string, completion: Record<string, unknown>) => {
                    pushedCompletions.push(completion);
                    return { commitHash: nextCommit?.commitHash };
                },
            },
            correlatedLogger: logger,
        },
        unprocessedReviewComments: options.reviewComments ?? [], llm: null, redisClient: {},
        prProcessingLockKey: 'lock', prProcessingLockToken: 'token',
        ...(options.refreshPullRequestText !== undefined && { refreshPullRequestText: options.refreshPullRequestText }),
        ...(options.recoveredCompletion && { recoveredCompletion: options.recoveredCompletion }),
    } as never, 'https://propr.test/tasks/task-7');
}

beforeEach(() => {
    events.length = 0;
    refreshCalls.length = 0;
    errorLogs.length = 0;
    refreshFailure = null;
    pushedCompletions.length = 0;
    nextCommit = { commitHash: 'c'.repeat(40), filesChanged: ['src/widget.ts'] };
});

test('a follow-up that pushed a commit refreshes the pull request text once, after the task is completed', async () => {
    await runFollowUp({ correlationId: 'corr-1', reviewComments: [{ id: 51, actionableFindings: [] }] });
    assert.equal(refreshCalls.length, 1);
    const [call] = refreshCalls;
    assert.equal(call.octokit, octokit);
    assert.equal(call.repoOwner, 'acme');
    assert.equal(call.repoName, 'widgets');
    assert.equal(call.pullRequestNumber, 7);
    assert.equal(call.followUpSummary, 'Fixed the widget');
    assert.equal(call.taskId, 'task-7');
    assert.equal(call.correlationId, 'corr-1');
    assert.equal(call.logger, logger);
    assert.deepEqual(events, ['comment-published', 'review-findings', 'task-completed', 'commit-hash-saved', 'refresh']);
});

test('without an agent summary the commit message describes the follow-up, and the task id correlates it', async () => {
    await runFollowUp({ summarySelection: 'none' });
    assert.equal(refreshCalls.length, 1);
    assert.equal(refreshCalls[0].followUpSummary, 'fix: the commit message');
    assert.equal(refreshCalls[0].correlationId, 'task-7');
});

test('a continuation follow-up refreshes the continuation pull request its commits landed on', async () => {
    await runFollowUp({ continuation: { continuation_pr: 12, base_branch: 'main', branch_name: 'propr/continuation' } });
    assert.equal(refreshCalls.length, 1);
    assert.equal(refreshCalls[0].pullRequestNumber, 12);
});

test('an explicit refreshPullRequestText: true refreshes like the default', async () => {
    await runFollowUp({ refreshPullRequestText: true });
    assert.equal(refreshCalls.length, 1);
});

test('refreshPullRequestText: false leaves the pull request text alone', async () => {
    await runFollowUp({ refreshPullRequestText: false });
    assert.equal(refreshCalls.length, 0);
});

test('the pending completion saves the workflow setting so a recovered publication can honour it', async () => {
    await runFollowUp({ refreshPullRequestText: false });
    assert.equal(pushedCompletions.at(-1)?.refreshPullRequestText, false);
    await runFollowUp();
    assert.equal(pushedCompletions.at(-1)?.refreshPullRequestText, true);
});

for (const [saved, expected] of [[true, 1], [false, 0], [undefined, 0]] as const) {
    test(`a recovered publication saved with refreshPullRequestText ${saved} refreshes ${expected} time(s)`, async () => {
        await runFollowUp({
            recoveredCompletion: {
                commitResult: nextCommit, changesSummary: 'Fixed the widget', commitMessage: 'fix: the commit message',
                ...(saved !== undefined && { refreshPullRequestText: saved }),
            },
        });
        assert.equal(refreshCalls.length, expected);
    });
}

test('a follow-up without a commit leaves the pull request text alone', async () => {
    nextCommit = null;
    await runFollowUp();
    assert.equal(refreshCalls.length, 0);
});

test('an unexpected refresh failure is logged as an error with its stack and does not fail the follow-up', async () => {
    refreshFailure = new Error('module failed to load');
    await runFollowUp();
    assert.equal(refreshCalls.length, 1);
    assert.equal(errorLogs.length, 1);
    assert.equal(errorLogs[0].err, refreshFailure);
    assert.equal(errorLogs[0].pullRequestNumber, 7);
});
