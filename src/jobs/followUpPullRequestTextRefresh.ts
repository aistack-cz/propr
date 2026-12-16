import type { PostExecutionParams, ReadyPostExecutionState } from './prCommentPostExecution.js';

/** Saved with a pending publication, so its recovery keeps the workflow's choice. */
export interface SavedRefreshSetting {
    /** `pull_request.refresh_description` at execution; older checkpoints lack it and do not refresh. */
    refreshPullRequestText?: boolean;
}

interface FollowUpOutcome {
    octokit: ReadyPostExecutionState['octokit'];
    commitResult: { commitHash?: string } | null | undefined;
    changesSummary: string;
    commitMessage: string;
}

/**
 * Revises the text of the pull request a follow-up's commits landed on (a
 * continuation's own PR when there is one). Only after a commit and unless the
 * workflow opted out. The refresh is loaded lazily and best effort: a failure
 * only logs, so it never fails a published follow-up.
 */
export async function refreshFollowUpPullRequestText(params: PostExecutionParams, outcome: FollowUpOutcome): Promise<void> {
    // A recovered publication runs without the workflow: it uses the setting saved with the completion.
    const enabled = params.recoveredCompletion
        ? params.recoveredCompletion.refreshPullRequestText === true
        : params.refreshPullRequestText !== false;
    if (!outcome.commitResult || !enabled) return;
    const { context, taskId } = params;
    const continuation = context.publication.continuation;
    const pullRequestNumber = continuation ? continuation.continuation_pr : context.pullRequestNumber;
    if (!pullRequestNumber) return;
    try {
        const { refreshPullRequestText } = await import('./pullRequestTextRefresh.js');
        await refreshPullRequestText({
            octokit: outcome.octokit, repoOwner: context.repoOwner, repoName: context.repoName, pullRequestNumber,
            followUpSummary: outcome.changesSummary || outcome.commitMessage,
            taskId, correlationId: params.job.data.correlationId ?? taskId, logger: context.correlatedLogger,
        });
    } catch (error) {
        // The refresh logs its own expected failures and never throws: reaching here (say, the module failed to load) is a bug.
        context.correlatedLogger.error({ pullRequestNumber, err: error }, 'Could not refresh pull request text');
    }
}
