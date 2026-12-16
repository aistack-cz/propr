import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';

process.env.PROPR_DEMO_MODE = 'true';

await mock.module('../src/config/repositoryPrTitleStatusSetting.js', { namedExports: {
    loadRepositoryPrTitleStatus: async () => true,
    resolveRepositoryPrTitleStatus: () => true,
} });

const { closeConnection } = await import('../src/db/connection.js');
const { ensureEpicPR } = await import('../src/services/epicPRService.js');
const { disablePullRequestStatusSync } = await import('../src/services/pullRequestStatus/pullRequestStatusSync.js');

after(async () => {
    disablePullRequestStatusSync();
    await closeConnection();
});

function repositoryOctokit(template: string | null) {
    const created: Array<Record<string, unknown>> = [];
    const octokit = {
        request: async (route: string, parameters: Record<string, unknown>) => {
            if (route === 'GET /repos/{owner}/{repo}/contents/{path}') {
                if (template === null) throw Object.assign(new Error('Not Found'), { status: 404 });
                return { data: { type: 'file', encoding: 'base64', content: Buffer.from(template, 'utf8').toString('base64') } };
            }
            if (route === 'GET /repos/{owner}/{repo}/git/ref/{ref}') return { data: { object: { sha: 'abc' } } };
            if (route === 'POST /repos/{owner}/{repo}/pulls') {
                created.push(parameters);
                return { data: { number: 900, html_url: 'https://github.com/acme/widgets/pull/900' } };
            }
            return { data: {} };
        },
    };
    return { created, octokit: octokit as never };
}

const options = { owner: 'acme', repoName: 'widgets', firstIssueId: 12, planName: 'Plugin system', baseBranch: 'main' };

test('an epic PR is titled feat: <plan name> when the repository has no template', async () => {
    disablePullRequestStatusSync();
    const { created, octokit } = repositoryOctokit(null);
    const result = await ensureEpicPR({ ...options, octokit });
    assert.equal(result.success, true);
    assert.equal(created[0].title, 'feat: Plugin system');
});

test('the repository epic_title section titles the epic PR', async () => {
    disablePullRequestStatusSync();
    const { created, octokit } = repositoryOctokit('## epic_title\nepic({{plan_name}})');
    const result = await ensureEpicPR({ ...options, octokit });
    assert.equal(result.success, true);
    assert.equal(created[0].title, 'epic(Plugin system)');
});
