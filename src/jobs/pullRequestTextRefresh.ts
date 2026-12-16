import type { Logger } from 'pino';
import { PR_BODY_MAX_LENGTH, PR_TITLE_MAX_LENGTH, readStatusSlot, stripStatusSlot } from '@propr/shared';
import {
    appendVisualPreviewSection,
    isEpicPullRequestTitle,
    PULL_REQUEST_TEXT_MAX_COMMITS,
    PULL_REQUEST_TEXT_MAX_FILES,
    revisePullRequestText,
    stripPullRequestStatusBlock,
    VISUAL_PREVIEW_MARKER,
} from '@propr/core';
import { pullRequestStatusBlockReserve, writePullRequestBody } from '../github/pullRequestBodyWriter.js';

export interface PullRequestTextRefreshOptions {
    octokit: { request: <T = unknown>(route: string, params: Record<string, unknown>) => Promise<T> };
    repoOwner: string;
    repoName: string;
    pullRequestNumber: number;
    followUpSummary: string;
    taskId?: string;
    correlationId?: string;
    logger: Logger;
}

export interface PullRequestTextRefreshDeps {
    revise?: typeof revisePullRequestText;
    write?: typeof writePullRequestBody;
}

/** Any non-null block gives the reserve its maximum, the room the live status can grow to. */
const STATUS_BLOCK_PLACEHOLDER = 'status';
/** Length of the "\n\n---\n\n" separator the preview section is appended after. */
const PREVIEW_SEPARATOR_MARGIN = 7;

/** Same extraction as the goal completion: the last preview marker to the end. */
function splitVisualPreview(body: string): { before: string; section: string } {
    const markerIndex = body.lastIndexOf(VISUAL_PREVIEW_MARKER);
    return markerIndex < 0
        ? { before: body, section: '' }
        : { before: body.slice(0, markerIndex), section: body.slice(markerIndex).trim() };
}

/** GitHub lists a PR's commits oldest first and at most 250: read the last page(s) to get the newest. */
const COMMITS_PER_PAGE = 100;
const COMMITS_LISTING_LIMIT = 250;

type CommitEntry = { commit?: { message?: string } };

async function newestCommitSubjects(
    octokit: PullRequestTextRefreshOptions['octokit'],
    params: Record<string, unknown>,
    commitCount: number | undefined,
): Promise<string[]> {
    const route = 'GET /repos/{owner}/{repo}/pulls/{pull_number}/commits';
    const lastPage = commitCount && commitCount > 0
        ? Math.ceil(Math.min(commitCount, COMMITS_LISTING_LIMIT) / COMMITS_PER_PAGE)
        : 1;
    const fetchPage = async (page: number) => (await octokit.request<{ data: CommitEntry[] }>(
        route, { ...params, per_page: COMMITS_PER_PAGE, page })).data;
    let entries = await fetchPage(lastPage);
    if (entries.length < PULL_REQUEST_TEXT_MAX_COMMITS && lastPage > 1) {
        entries = [...await fetchPage(lastPage - 1), ...entries];
    }
    return entries
        .map(entry => (entry.commit?.message ?? '').split('\n')[0].trim())
        .filter(Boolean)
        .slice(-PULL_REQUEST_TEXT_MAX_COMMITS);
}

type PullData = { title?: string | null; body?: string | null; commits?: number };

/** The text a person can edit: the title without its status slot and the body without the status block. */
function editableText(pull: PullData): { title: string; body: string } {
    return { title: stripStatusSlot(pull.title ?? ''), body: stripPullRequestStatusBlock(pull.body ?? '') };
}

/**
 * Revises the PR title and body after a follow-up run pushed commits. Best
 * effort: it never throws, and writes only when the text really changed.
 */
export async function refreshPullRequestText(
    options: PullRequestTextRefreshOptions,
    deps: PullRequestTextRefreshDeps = {},
): Promise<'updated' | 'unchanged' | 'skipped'> {
    const { octokit, repoOwner: owner, repoName: repo, pullRequestNumber, logger } = options;
    const revise = deps.revise ?? revisePullRequestText;
    const write = deps.write ?? writePullRequestBody;
    try {
        const params = { owner, repo, pull_number: pullRequestNumber };
        const pull = (await octokit.request<{ data: PullData }>('GET /repos/{owner}/{repo}/pulls/{pull_number}', params)).data;
        // An epic's body is regenerated wholesale from its plan; revising it would be overwritten.
        if (isEpicPullRequestTitle(pull.title)) return 'skipped';
        const files = await octokit.request<{ data: Array<{ filename: string; additions?: number; deletions?: number }> }>(
            'GET /repos/{owner}/{repo}/pulls/{pull_number}/files', { ...params, per_page: 100 });

        const title = stripStatusSlot(pull.title ?? '');
        const liveBody = pull.body ?? '';
        const { before, section: previewSection } = splitVisualPreview(liveBody);
        const body = stripPullRequestStatusBlock(before).trim();
        const subjects = await newestCommitSubjects(octokit, params, pull.commits);
        const changedFiles = files.data.slice(0, PULL_REQUEST_TEXT_MAX_FILES).map(file => ({
            path: file.filename, additions: file.additions ?? 0, deletions: file.deletions ?? 0,
        }));

        const maxBodyLength = PR_BODY_MAX_LENGTH
            - pullRequestStatusBlockReserve(STATUS_BLOCK_PLACEHOLDER)
            - previewSection.length
            - PREVIEW_SEPARATOR_MARGIN;
        // The writer keeps the live slot in front of the title, so the title gets what is left.
        const slot = readStatusSlot(pull.title);
        const maxTitleLength = slot === null ? PR_TITLE_MAX_LENGTH : PR_TITLE_MAX_LENGTH - (slot.length + 1);
        const revised = await revise(
            { title, body, commits: subjects, files: changedFiles, followUpSummary: options.followUpSummary, maxBodyLength, maxTitleLength },
            {
                taskId: options.taskId,
                correlationId: options.correlationId,
                issueRef: { number: pullRequestNumber, repoOwner: owner, repoName: repo },
                prNumber: pullRequestNumber,
            },
        );
        if (!revised) return 'unchanged';

        const revisedBody = revised.body.trim();
        const revisedTitle = revised.title.trim();
        const titleChanged = revisedTitle !== title.trim();
        if (revisedBody === body && !titleChanged) return 'unchanged';

        try {
            await write(octokit, {
                owner, repo, pullNumber: pullRequestNumber,
                body: appendVisualPreviewSection(revisedBody, previewSection),
                // Left out, the writer keeps the live title, including a rename it did not see.
                ...(titleChanged ? { title: revisedTitle } : {}),
                // A person may have edited the PR since it was read: the writer checks under the body lock, and their text wins.
                expected: editableText(pull),
            });
        } catch (error) {
            if ((error as Error).name !== 'PullRequestTextChangedError') throw error;
            logger.info({ owner, repo, prNumber: pullRequestNumber }, 'Pull request text changed during the refresh; it stays');
            return 'unchanged';
        }
        logger.info({ owner, repo, prNumber: pullRequestNumber }, 'Refreshed pull request text after follow-up');
        return 'updated';
    } catch (error) {
        logger.warn({ owner, repo, prNumber: pullRequestNumber, error: (error as Error).message }, 'Failed to refresh pull request text');
        return 'skipped';
    }
}
