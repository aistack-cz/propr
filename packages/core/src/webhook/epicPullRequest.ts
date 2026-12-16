import { stripStatusSlot } from '@propr/shared';
import { isEpicBranch } from '../services/epicPRService.js';

/** Legacy epic PR titles start with `[Epic]`, after the status slot when the title has one (prTitleStatus). New epic PRs follow the repository's title convention, so `isEpicPullRequest` also checks the head branch. */
export function isEpicPullRequestTitle(title: string | null | undefined): boolean {
    return stripStatusSlot(title ?? '').startsWith('[Epic]');
}

/**
 * An epic PR is recognised by its head branch, or by the legacy `[Epic]` title.
 * The branch counts only when it lives in `repository` itself: a fork's branch
 * never counts as an epic branch (pullRequestStatusFacts.epicHeadRef).
 */
export function isEpicPullRequest(
    pullRequest: { title?: string | null; head?: { ref?: string | null; repo?: { full_name?: string | null } | null } | null },
    repository: string,
): boolean {
    const headRepository = pullRequest.head?.repo?.full_name;
    const sameRepository = typeof headRepository === 'string' && headRepository.toLowerCase() === repository.toLowerCase();
    return (sameRepository && isEpicBranch(pullRequest.head?.ref ?? '')) || isEpicPullRequestTitle(pullRequest.title);
}
