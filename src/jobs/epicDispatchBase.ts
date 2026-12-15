import type { Logger } from 'pino';
import type { getAuthenticatedOctokit } from '@propr/core';
import type { DispatcherDeps } from './issueJobDispatcher.js';

export type Octokit = Awaited<ReturnType<typeof getAuthenticatedOctokit>>;

export class EpicBranchUnknownError extends Error {
    constructor() {
        super("This issue belongs to an epic, but ProPR cannot tell which branch the epic uses, so it was not started. Add the epic's `base-<branch>` label to this issue, then remove and add the trigger label again.");
        this.name = 'EpicBranchUnknownError';
    }
}

/**
 * The base an epic child runs on, or null when the issue is not a child of an epic.
 * An epic child runs on its epic's branch, whatever other base labels it carries, unless
 * the epic branch no longer exists (an old epic that merged or was abandoned before landings
 * were recorded): then its own base labels win.
 * Throws EpicBranchUnknownError, which holds the dispatch, when the issue belongs to an
 * epic whose branch is unknown and it has no base label to go by.
 */
export async function epicBaseOrHold(
    deps: DispatcherDeps, { repository, issueNumber, baseLabels, octokit }: { repository: string; issueNumber: number; baseLabels: string[]; octokit?: Octokit },
    log: Logger,
): Promise<Array<{ branch: string; label: string }> | null> {
    const epic = await deps.epicForIssue?.(repository, issueNumber) ?? { kind: 'none' };
    if (epic.kind === 'unknown' && baseLabels.length === 0) throw new EpicBranchUnknownError();
    if (epic.kind !== 'epic') return null;
    const label = `base-${epic.branch}`;
    const ignored = baseLabels.filter(l => l !== label);
    const [owner, repo] = repository.split('/');
    if (ignored.length > 0 && octokit && deps.branchExists && !await deps.branchExists(octokit, { owner, repo }, epic.branch)) {
        log.warn({ issue: issueNumber, epicBranch: epic.branch, labels: ignored }, 'Epic child issue: epic branch no longer exists; using its base labels');
        return null;
    }
    if (ignored.length > 0) {
        log.warn({ issue: issueNumber, epicBranch: epic.branch, labels: ignored }, 'Epic child issue: ignoring base labels that are not its epic branch');
    }
    return [{ branch: epic.branch, label }];
}

/** A missing branch answers 404; any other failure counts as present, so the epic branch is kept. */
export async function branchExistsOnGitHub(
    octokit: Octokit, { owner, repo }: { owner: string; repo: string }, branch: string,
): Promise<boolean> {
    try {
        await octokit.request('GET /repos/{owner}/{repo}/branches/{branch}', { owner, repo, branch });
        return true;
    } catch (error) {
        return (error as { status?: number }).status !== 404;
    }
}
