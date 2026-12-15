import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { PR_TEMPLATE_MAX_BYTES } from '@propr/shared';
import { defaultEpicPRTitle, resolveEpicPRTitle } from '../src/services/epicPRTitle.js';
import { closeConnection } from '../src/db/connection.js';

after(() => closeConnection());

type Call = { endpoint: string; options: Record<string, unknown> };

function fakeOctokit(respond: () => unknown) {
    const calls: Call[] = [];
    return {
        calls,
        octokit: {
            request: async (endpoint: string, options: Record<string, unknown>) => {
                calls.push({ endpoint, options });
                return respond();
            },
        } as never,
    };
}

const file = (bytes: Buffer) => ({ data: { type: 'file', encoding: 'base64', content: bytes.toString('base64') } });
const textFile = (text: string) => file(Buffer.from(text, 'utf8'));
const input = { owner: 'acme', repo: 'widgets', targetBranch: 'main', planName: 'Plugin system', branch: '12-epic-plugin-system-abc' };

test('defaultEpicPRTitle prefixes feat', () => {
    assert.equal(defaultEpicPRTitle('Plugin system'), 'feat: Plugin system');
});

test('defaultEpicPRTitle keeps a commit-format plan name', () => {
    for (const name of ['fix(api): retry', 'feat!: drop v1', 'chore: tidy']) assert.equal(defaultEpicPRTitle(name), name);
    assert.equal(defaultEpicPRTitle('Fix: x'), 'feat: Fix: x');
});

test('the epic_title section shapes the title', async () => {
    const { octokit, calls } = fakeOctokit(() => textFile('## epic_title\n[Epic] {{plan_name}}'));
    assert.equal(await resolveEpicPRTitle(octokit, input), '[Epic] Plugin system');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.ref, 'main');
    assert.equal(calls[0].options.path, '.propr/pr-template.md');
});

test('a template without epic_title keeps the default', async () => {
    const { octokit } = fakeOctokit(() => textFile('## title\n{{issue_title}}'));
    assert.equal(await resolveEpicPRTitle(octokit, input), 'feat: Plugin system');
});

test('an empty epic_title keeps the default', async () => {
    const { octokit } = fakeOctokit(() => textFile('## epic_title\n\n'));
    assert.equal(await resolveEpicPRTitle(octokit, input), 'feat: Plugin system');
});

test('a missing or unreadable template keeps the default', async () => {
    for (const respond of [
        () => { throw Object.assign(new Error('Not Found'), { status: 404 }); },
        () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); },
        () => file(Buffer.from([0xff, 0xfe, 0xfd])),
    ]) {
        const { octokit } = fakeOctokit(respond);
        assert.equal(await resolveEpicPRTitle(octokit, input), 'feat: Plugin system');
    }
});

test('an oversized template keeps the default', async () => {
    const { octokit } = fakeOctokit(() => file(Buffer.alloc(PR_TEMPLATE_MAX_BYTES + 1, 'a')));
    assert.equal(await resolveEpicPRTitle(octokit, input), 'feat: Plugin system');
});

test('a directory listing keeps the default', async () => {
    const { octokit } = fakeOctokit(() => ({ data: [{ type: 'file', name: 'pr-template.md' }] }));
    assert.equal(await resolveEpicPRTitle(octokit, input), 'feat: Plugin system');
});
