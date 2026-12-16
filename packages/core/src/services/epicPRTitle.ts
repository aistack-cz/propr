import { PR_TEMPLATE_MAX_BYTES, PR_TEMPLATE_PATH, PR_TEMPLATE_PLACEHOLDERS, composePrTitle, parsePrTemplate, type PrTemplateValues } from '@propr/shared';
import type { getAuthenticatedOctokit } from '../auth/githubAuth.js';
import logger from '../utils/logger.js';
import { redactSecrets } from '../utils/secretRedaction.js';

type OctokitLike = Awaited<ReturnType<typeof getAuthenticatedOctokit>>;

const COMMIT_HEADER = /^[a-z]+(\([^)\s]+\))?!?: \S/;

/** The plan name when it already starts with a commit-format header, else `feat: <plan name>`. */
export function defaultEpicPRTitle(planName: string): string {
    return COMMIT_HEADER.test(planName) ? planName : `feat: ${planName}`;
}

/**
 * Placeholder values for `epic_title`: `plan_name`, `branch` and `repository`;
 * every other placeholder renders empty. Built here rather than with
 * workflow/prTemplate's buildPrTemplateValues, whose model lookups would pull
 * the database connection into epicPRService.
 */
function epicTitleValues(input: { planName: string; branch: string; repository: string }): PrTemplateValues {
    const values = Object.fromEntries(Object.keys(PR_TEMPLATE_PLACEHOLDERS).map(name => [name, ''])) as PrTemplateValues;
    values.plan_name = redactSecrets(input.planName.replace(/\s+/g, ' ').trim());
    values.branch = redactSecrets(input.branch);
    values.repository = redactSecrets(input.repository);
    return values;
}

async function readTemplate(octokit: Pick<OctokitLike, 'request'>, owner: string, repo: string, ref: string): Promise<string> {
    const response = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', { owner, repo, path: PR_TEMPLATE_PATH, ref }) as
        { data: { type?: string; encoding?: string; content?: unknown } | unknown[] };
    const file = response.data;
    if (Array.isArray(file) || file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string') {
        throw new Error(`${PR_TEMPLATE_PATH} must be a regular UTF-8 file`);
    }
    const bytes = Buffer.from(file.content, 'base64');
    if (bytes.length > PR_TEMPLATE_MAX_BYTES) throw new Error(`${PR_TEMPLATE_PATH} exceeds ${PR_TEMPLATE_MAX_BYTES / 1024} KiB`);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/**
 * Epic pull request title: the repository's `## epic_title` section of
 * `.propr/pr-template.md` on the target branch, else the default. Never throws.
 */
export async function resolveEpicPRTitle(
    octokit: Pick<OctokitLike, 'request'>,
    input: { owner: string; repo: string; targetBranch: string; planName: string; branch: string },
): Promise<string> {
    const fallback = defaultEpicPRTitle(input.planName);
    try {
        const content = await readTemplate(octokit, input.owner, input.repo, input.targetBranch);
        const values = epicTitleValues({ planName: input.planName, branch: input.branch, repository: `${input.owner}/${input.repo}` });
        return composePrTitle(fallback, parsePrTemplate(content), values, redactSecrets, 'epic_title');
    } catch (error) {
        const context = { owner: input.owner, repo: input.repo, targetBranch: input.targetBranch, error: (error as Error).message };
        if ((error as { status?: number }).status === 404) logger.debug(context, 'No epic PR title template; using the default title');
        else logger.warn(context, 'Epic PR title template not applied; using the default title');
        return fallback;
    }
}
