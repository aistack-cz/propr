import logger from '../utils/logger.js';
import { isEpicBranch } from '../services/epicPRService.js';
import { planBaseBranchFromConfig } from '../services/planBaseBranch.js';

export interface EpicPullRequestCandidate {
    number: number;
    headBranch: string;
    /** `owner/name` of the head repository; null or undefined when unknown or deleted. */
    headRepository: string | null | undefined;
    /** The branch the pull request targets. */
    baseBranch?: string | null;
    /** The repository default branch, the base of a plan that does not set its own. */
    defaultBranch?: string | null;
}

/** The fields of a pull request that identify it as a plan's epic pull request. */
export function epicCandidateOf(pr: {
    number: number;
    head: { ref: string; repo?: { full_name?: string } | null };
    base: { ref: string; repo?: { default_branch?: string | null } | null };
}): EpicPullRequestCandidate {
    return {
        number: pr.number, headBranch: pr.head.ref, headRepository: pr.head.repo?.full_name,
        baseBranch: pr.base.ref, defaultBranch: pr.base.repo?.default_branch ?? null,
    };
}

export interface PlanEpicPullRequest {
    /** The plan's epic execution is still dispatching or merging children into the epic branch. */
    executionActive: boolean;
}

/**
 * The plan whose epic pull request this is, or null: its head is an epic branch
 * in the repository itself (never a fork), a plan holds that branch, and, when
 * the plan recorded its epic PR number, it is this pull request. When no number
 * is recorded, the pull request must target the plan's base branch (its
 * `baseBranch`, else the repository default branch); an unknown base does not
 * match. A failed lookup counts as not an epic pull request.
 */
export async function findPlanEpicPullRequest(repository: string, pr: EpicPullRequestCandidate): Promise<PlanEpicPullRequest | null> {
    if (!isEpicBranch(pr.headBranch)) return null;
    if (pr.headRepository?.toLowerCase() !== repository.toLowerCase()) return null;
    try {
        const { resolveEpicPullRequestPlan } = await import('../services/epicReviewContext.js');
        const plan = await resolveEpicPullRequestPlan(repository, { number: pr.number, headBranch: pr.headBranch });
        if (!plan) return null;
        const recorded = Number(plan.contextConfig.epicPrNumber);
        if (Number.isSafeInteger(recorded) && recorded > 0) {
            if (recorded !== pr.number) return null;
        } else {
            const expectedBase = planBaseBranchFromConfig(plan.contextConfig) ?? pr.defaultBranch ?? null;
            if (!expectedBase || !pr.baseBranch || expectedBase !== pr.baseBranch) return null;
        }
        return { executionActive: plan.executionStatus === 'active' };
    } catch (error) {
        logger.warn(
            { repository, pullNumber: pr.number, headBranch: pr.headBranch, error: (error as Error).message },
            'Epic pull request lookup failed; not treating the pull request as an epic pull request'
        );
        return null;
    }
}

/** Whether a pull request is the epic pull request of a plan (see `findPlanEpicPullRequest`). */
export async function isPlanEpicPullRequest(repository: string, pr: EpicPullRequestCandidate): Promise<boolean> {
    return await findPlanEpicPullRequest(repository, pr) !== null;
}
