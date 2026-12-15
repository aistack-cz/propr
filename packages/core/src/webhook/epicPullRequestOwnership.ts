import logger from '../utils/logger.js';
import { isEpicBranch } from '../services/epicPRService.js';

export interface EpicPullRequestCandidate {
    number: number;
    headBranch: string;
    /** `owner/name` of the head repository; null or undefined when unknown or deleted. */
    headRepository: string | null | undefined;
}

/**
 * Whether a pull request is the epic pull request of a plan: its head is an
 * epic branch in the repository itself (never a fork), a plan holds that
 * branch, and, when the plan recorded its epic PR number, it is this pull
 * request. A failed lookup counts as not an epic pull request.
 */
export async function isPlanEpicPullRequest(repository: string, pr: EpicPullRequestCandidate): Promise<boolean> {
    if (!isEpicBranch(pr.headBranch)) return false;
    if (pr.headRepository?.toLowerCase() !== repository.toLowerCase()) return false;
    try {
        const { resolveEpicPullRequestPlan } = await import('../services/epicReviewContext.js');
        const plan = await resolveEpicPullRequestPlan(repository, { number: pr.number, headBranch: pr.headBranch });
        if (!plan) return false;
        const recorded = Number(plan.contextConfig.epicPrNumber);
        return !(Number.isSafeInteger(recorded) && recorded > 0) || recorded === pr.number;
    } catch (error) {
        logger.warn(
            { repository, pullNumber: pr.number, headBranch: pr.headBranch, error: (error as Error).message },
            'Epic pull request lookup failed; not treating the pull request as an epic pull request'
        );
        return false;
    }
}
