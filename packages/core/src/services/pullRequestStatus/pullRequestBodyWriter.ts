/**
 * The writer other ProPR code uses to rewrite a pull request's body and title
 * without losing the status block or title slot the status sync maintains.
 * The sync module registers its runtime state here, so this module never
 * imports it back.
 */
import type { Redis } from 'ioredis';
import { PR_BODY_MAX_LENGTH, PR_TITLE_MAX_LENGTH, readStatusSlot, stripStatusSlot } from '@propr/shared';
import { getUltrafixStateRedis } from '../../webhook/checkRunHelpers.js';
import { withPullRequestBodyLock } from './pullRequestBodyLock.js';
import { preservePullRequestStatusBlock, stripPullRequestStatusBlock } from './pullRequestStatusBlock.js';

type LockRedis = Pick<Redis, 'set' | 'eval' | 'get'>;

/** Whether this process maintains the status, and the Redis it was enabled with (undefined: the default). */
export interface PullRequestBodyWriterRuntime { enabled: boolean; redis?: LockRedis | null }

let runtime: () => PullRequestBodyWriterRuntime = () => ({ enabled: false });

export function setPullRequestBodyWriterRuntime(next: () => PullRequestBodyWriterRuntime): void {
    runtime = next;
}

export interface PullRequestBodyUpdate {
    owner: string;
    repo: string;
    pullNumber: number;
    body: string;
    title?: string;
    /**
     * The editable text (title without status slot, body without status block)
     * the writer based its change on. When the live text differs, nothing is
     * written and PullRequestTextChangedError is thrown.
     */
    expected?: { title: string; body: string };
}

/** The pull request's text changed since the writer read it; nothing was written. */
export class PullRequestTextChangedError extends Error {
    constructor() {
        super('Pull request text changed since it was read');
        this.name = 'PullRequestTextChangedError';
    }
}

/**
 * The one way other ProPR code rewrites a pull request body: re-reads the
 * current body under the body lock and carries the status block over, so the
 * writer neither drops nor duplicates it. Skips the PATCH when nothing changes.
 * Without status maintenance in this process the body is written as given.
 */
export async function updatePullRequestBody<T = { data: { body?: string | null } }>(
    github: { request: <R = unknown>(route: string, parameters: Record<string, unknown>) => Promise<R> },
    target: PullRequestBodyUpdate,
    options: { preserveStatusBlock?: boolean; redis?: LockRedis | null } = {},
): Promise<T> {
    const { owner, repo, pullNumber, body, title, expected } = target;
    const patch = (fields: { body?: string; title?: string }) => github.request<T>('PATCH /repos/{owner}/{repo}/pulls/{pull_number}', { owner, repo, pull_number: pullNumber, ...fields });
    const readPull = async () => (await github.request<{ data: { body?: string | null; title?: string | null } }>('GET /repos/{owner}/{repo}/pulls/{pull_number}', { owner, repo, pull_number: pullNumber })).data;
    const assertExpected = (currentPull: { body?: string | null; title?: string | null } | undefined) => {
        if (!expected) return;
        if (stripStatusSlot(currentPull?.title ?? '') !== expected.title || stripPullRequestStatusBlock(currentPull?.body ?? '') !== expected.body) {
            throw new PullRequestTextChangedError();
        }
    };
    const live = runtime();
    if (!(options.preserveStatusBlock ?? live.enabled)) {
        if (expected) assertExpected(await readPull());
        return await patch(title === undefined ? { body } : { body, title });
    }
    const redis = options.redis !== undefined ? options.redis : (live.redis !== undefined ? live.redis : getUltrafixStateRedis());
    return await withPullRequestBodyLock(`${owner}/${repo}`, pullNumber, redis, async lease => {
        const currentPull = await readPull();
        // Checked under the lock, so an edit made after the caller's read is never overwritten.
        assertExpected(currentPull);
        const current = currentPull?.body ?? '';
        const preserved = preservePullRequestStatusBlock(body, current);
        // The writer's text wins over the block; the next status sync fits the block back in if it can.
        const next = preserved.length > PR_BODY_MAX_LENGTH ? stripPullRequestStatusBlock(body) : preserved;
        // The title keeps the live status slot, so the slot the status sync wrote is never lost or duplicated.
        let nextTitle: string | undefined;
        if (title !== undefined) {
            const currentTitle = currentPull?.title ?? '';
            const slot = readStatusSlot(currentTitle);
            const bare = stripStatusSlot(title);
            const withSlot = slot ? `${slot} ${bare}` : bare;
            const written = withSlot.length > PR_TITLE_MAX_LENGTH ? bare : withSlot;
            if (written !== currentTitle) nextTitle = written;
        }
        if (next === current && nextTitle === undefined) return { data: { body: current } } as T;
        await lease.assertHeld();
        return await patch({ ...(next === current ? {} : { body: next }), ...(nextTitle === undefined ? {} : { title: nextTitle }) });
    });
}
