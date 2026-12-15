import { stripStatusSlot } from '@propr/shared';
import { isEpicBranch } from '../services/epicPRService.js';

/** Legacy epic PR titles start with `[Epic]`, after the status slot when the title has one (prTitleStatus). New epic PRs follow the repository's title convention, so `isEpicPullRequest` also checks the head branch. */
export function isEpicPullRequestTitle(title: string | null | undefined): boolean {
    return stripStatusSlot(title ?? '').startsWith('[Epic]');
}

/** An epic PR is recognised by its head branch, or by the legacy `[Epic]` title. */
export function isEpicPullRequest(pullRequest: { title?: string | null; head?: { ref?: string | null } | null }): boolean {
    return isEpicBranch(pullRequest.head?.ref ?? '') || isEpicPullRequestTitle(pullRequest.title);
}
