import type { Logger } from 'pino';
import type { DispatcherDeps } from './issueJobDispatcher.js';

export class EpicBranchUnknownError extends Error {
    constructor() {
        super("This issue belongs to an epic, but ProPR cannot tell which branch the epic uses, so it was not started. Add the epic's `base-<branch>` label to this issue, then remove and add the trigger label again.");
        this.name = 'EpicBranchUnknownError';
    }
}

/**
 * The base an epic child runs on, or null when the issue is not a child of an epic.
 * An epic child runs on its epic's branch, whatever other base labels it carries.
 * Throws EpicBranchUnknownError, which holds the dispatch, when the issue belongs to an
 * epic whose branch is unknown and it has no base label to go by.
 */
export async function epicBaseOrHold(
    deps: DispatcherDeps, { repository, issueNumber, baseLabels }: { repository: string; issueNumber: number; baseLabels: string[] }, log: Logger,
): Promise<Array<{ branch: string; label: string }> | null> {
    const epic = await deps.epicForIssue?.(repository, issueNumber) ?? { kind: 'none' };
    if (epic.kind === 'unknown' && baseLabels.length === 0) throw new EpicBranchUnknownError();
    if (epic.kind !== 'epic') return null;
    const label = `base-${epic.branch}`;
    const ignored = baseLabels.filter(l => l !== label);
    if (ignored.length > 0) {
        log.warn({ issue: issueNumber, epicBranch: epic.branch, labels: ignored }, 'Epic child issue: ignoring base labels that are not its epic branch');
    }
    return [{ branch: epic.branch, label }];
}
