import type { Logger } from 'pino';
import { PR_BODY_MAX_LENGTH, stripStatusSlot } from '@propr/shared';
import {
    appendVisualPreviewSection,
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
        const pull = await octokit.request<{ data: { title?: string | null; body?: string | null; commits?: number } }>(
            'GET /repos/{owner}/{repo}/pulls/{pull_number}', params);
        const files = await octokit.request<{ data: Array<{ filename: string; additions?: number; deletions?: number }> }>(
            'GET /repos/{owner}/{repo}/pulls/{pull_number}/files', { ...params, per_page: 100 });

        const title = stripStatusSlot(pull.data.title ?? '');
        const liveBody = pull.data.body ?? '';
        const { before, section: previewSection } = splitVisualPreview(liveBody);
        const body = stripPullRequestStatusBlock(before).trim();
        const subjects = await newestCommitSubjects(octokit, params, pull.data.commits);
        const changedFiles = files.data.slice(0, PULL_REQUEST_TEXT_MAX_FILES).map(file => ({
            path: file.filename, additions: file.additions ?? 0, deletions: file.deletions ?? 0,
        }));

        const maxBodyLength = PR_BODY_MAX_LENGTH
            - pullRequestStatusBlockReserve(STATUS_BLOCK_PLACEHOLDER)
            - previewSection.length
            - PREVIEW_SEPARATOR_MARGIN;
        const revised = await revise(
            { title, body, commits: subjects, files: changedFiles, followUpSummary: options.followUpSummary, maxBodyLength },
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
        if (revisedBody === body && revisedTitle === title.trim()) return 'unchanged';

        await write(octokit, {
            owner, repo, pullNumber: pullRequestNumber,
            body: appendVisualPreviewSection(revisedBody, previewSection),
            title: revisedTitle,
        });
        logger.info({ owner, repo, prNumber: pullRequestNumber }, 'Refreshed pull request text after follow-up');
        return 'updated';
    } catch (error) {
        logger.warn({ owner, repo, prNumber: pullRequestNumber, error: (error as Error).message }, 'Failed to refresh pull request text');
        return 'skipped';
    }
}
