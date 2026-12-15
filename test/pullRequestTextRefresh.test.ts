import assert from 'node:assert/strict';
import { PR_BODY_MAX_LENGTH, PR_TITLE_MAX_LENGTH } from '@propr/shared';
import { after, test } from 'node:test';
import { refreshPullRequestText } from '../src/jobs/pullRequestTextRefresh.ts';

after(async () => {
  const { closeConnection } = await import('../packages/core/src/db/connection.ts');
  await closeConnection();
});

const STATUS_BLOCK = '<!-- propr:pr-status -->\n**ProPR** 🔨 Follow-up in progress · updated Dec 15 10:00 UTC\n<!-- /propr:pr-status -->';
const PREVIEW = '<!-- propr-visual-preview -->\npreview';

const logger = { info() {}, warn() {}, error() {}, debug() {} } as never;

type Pull = { title: string; body: string; commits?: number };

/** `reread` is what a second read of the PR returns (a person edited it meanwhile). */
function fakeOctokit(pull: Pull, calls: string[] = [], reread?: Pull) {
  let reads = 0;
  return {
    request: async (route: string, params: Record<string, unknown>) => {
      calls.push(`${route}#${params.page ?? ''}`);
      if (route === 'GET /repos/{owner}/{repo}/pulls/{pull_number}') { reads += 1; return { data: reads > 1 && reread ? reread : pull }; }
      if (route === 'GET /repos/{owner}/{repo}/pulls/{pull_number}/commits') {
        assert.equal(params.per_page, 100);
        if (params.page === 2) return { data: Array.from({ length: 30 }, (_, i) => ({ commit: { message: `c${100 + i}\n\nbody` } })) };
        if (params.page === 1 && pull.commits === 130) return { data: Array.from({ length: 100 }, (_, i) => ({ commit: { message: `c${i}` } })) };
        return { data: [{ commit: { message: 'feat: one\n\nbody' } }, { commit: { message: 'fix: two' } }] };
      }
      if (route === 'GET /repos/{owner}/{repo}/pulls/{pull_number}/files') {
        assert.equal(params.per_page, 100);
        return { data: [{ filename: 'src/a.ts', additions: 3, deletions: 1 }] };
      }
      throw new Error(`unexpected ${route}`);
    },
  } as never;
}

const options = (octokit: never) => ({
  octokit, repoOwner: 'acme', repoName: 'repo', pullRequestNumber: 7,
  followUpSummary: 'Added tests', logger,
});

test('refreshes body and title from the live PR', async () => {
  const octokit = fakeOctokit({ title: '🔨 feat: old title', body: `${STATUS_BLOCK}\n\nOld text\n\n${PREVIEW}` });
  let input: any;
  const writes: any[] = [];
  const result = await refreshPullRequestText(options(octokit), {
    revise: async (i) => { input = i; return { title: 'feat: new title', body: 'New text' }; },
    write: (async (_o: unknown, target: unknown) => { writes.push(target); return {}; }) as never,
  });

  assert.equal(result, 'updated');
  assert.equal(input.body, 'Old text');
  assert.equal(input.title, 'feat: old title');
  assert.deepEqual(input.commits, ['feat: one', 'fix: two']);
  assert.deepEqual(input.files, [{ path: 'src/a.ts', additions: 3, deletions: 1 }]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].title, 'feat: new title');
  assert.equal(writes[0].pullNumber, 7);
  assert.ok(writes[0].body.startsWith('New text'));
  assert.ok(writes[0].body.endsWith(PREVIEW));
});

test('writes nothing when the model keeps the text', async () => {
  const octokit = fakeOctokit({ title: 'feat: t', body: `${STATUS_BLOCK}\n\nOld text` });
  let written = false;
  const result = await refreshPullRequestText(options(octokit), {
    revise: async () => null,
    write: (async () => { written = true; return {}; }) as never,
  });
  assert.equal(result, 'unchanged');
  assert.equal(written, false);
});

test('writes nothing when the revision equals the current text', async () => {
  const octokit = fakeOctokit({ title: '🔨 feat: t', body: `${STATUS_BLOCK}\n\nOld text\n\n${PREVIEW}` });
  let written = false;
  const result = await refreshPullRequestText(options(octokit), {
    revise: async () => ({ title: 'feat: t', body: 'Old text\n' }),
    write: (async () => { written = true; return {}; }) as never,
  });
  assert.equal(result, 'unchanged');
  assert.equal(written, false);
});

test('never throws', async () => {
  const octokit = { request: async () => { throw new Error('boom'); } } as never;
  const result = await refreshPullRequestText(options(octokit), {
    revise: async () => ({ title: 'x', body: 'y' }),
    write: (async () => ({})) as never,
  });
  assert.equal(result, 'skipped');
});

test('reads the newest commits from the last page of a long PR', async () => {
  const calls: string[] = [];
  const octokit = fakeOctokit({ title: 'feat: t', body: 'Old text', commits: 130 }, calls);
  let input: any;
  await refreshPullRequestText(options(octokit), { revise: async (i) => { input = i; return null; } });
  const pages = calls.filter(c => c.includes('/commits')).map(c => c.split('#')[1]);
  assert.deepEqual(pages, ['2', '1']);
  assert.equal(input.commits.length, 50);
  assert.equal(input.commits[0], 'c80');
  assert.equal(input.commits[49], 'c129');
});

test('reserves room for the status block and the preview section', async () => {
  const octokit = fakeOctokit({ title: 'feat: t', body: `${STATUS_BLOCK}\n\nOld text\n\n${PREVIEW}` });
  let input: any;
  await refreshPullRequestText(options(octokit), { revise: async (i) => { input = i; return null; } });
  assert.equal(input.maxBodyLength, PR_BODY_MAX_LENGTH - 514 - PREVIEW.length - 7);
});

test('a failing write is skipped', async () => {
  const octokit = fakeOctokit({ title: 'feat: t', body: 'Old text' });
  const result = await refreshPullRequestText(options(octokit), {
    revise: async () => ({ title: 'feat: t', body: 'New text' }),
    write: (async () => { throw new Error('nope'); }) as never,
  });
  assert.equal(result, 'skipped');
});

test('sends no title when the revision keeps it', async () => {
  const octokit = fakeOctokit({ title: '🔨 feat: t', body: `${STATUS_BLOCK}\n\nOld text` });
  const writes: any[] = [];
  const result = await refreshPullRequestText(options(octokit), {
    revise: async () => ({ title: 'feat: t', body: 'New text' }),
    write: (async (_o: unknown, target: unknown) => { writes.push(target); return {}; }) as never,
  });
  assert.equal(result, 'updated');
  assert.equal(writes.length, 1);
  assert.equal('title' in writes[0], false);
});

for (const [name, reread] of [
  ['body', { title: '🔨 feat: t', body: `${STATUS_BLOCK}\n\nOld text edited by a person` }],
  ['title', { title: '🔨 feat: a person renamed it', body: `${STATUS_BLOCK}\n\nOld text` }],
] as const) {
  test(`writes nothing when a person edited the ${name} during the model call`, async () => {
    const octokit = fakeOctokit({ title: '🔨 feat: t', body: `${STATUS_BLOCK}\n\nOld text` }, [], reread);
    let written = false;
    const result = await refreshPullRequestText(options(octokit), {
      revise: async () => ({ title: 'feat: new', body: 'New text' }),
      write: (async () => { written = true; return {}; }) as never,
    });
    assert.equal(result, 'unchanged');
    assert.equal(written, false);
  });
}

test('a status change during the model call does not stop the write', async () => {
  const octokit = fakeOctokit({ title: '🔨 feat: t', body: `${STATUS_BLOCK}\n\nOld text` }, [],
    { title: '✅ feat: t', body: `${STATUS_BLOCK.replace('🔨 Follow-up in progress', '✅ Ready')}\n\nOld text` });
  const writes: any[] = [];
  const result = await refreshPullRequestText(options(octokit), {
    revise: async () => ({ title: 'feat: t', body: 'New text' }),
    write: (async (_o: unknown, target: unknown) => { writes.push(target); return {}; }) as never,
  });
  assert.equal(result, 'updated');
  assert.equal(writes.length, 1);
});

test('leaves epic pull requests alone', async () => {
  const octokit = fakeOctokit({ title: '🔨 [Epic] Settings rework', body: `${STATUS_BLOCK}\n\nOld text` });
  let revised = false;
  let written = false;
  const result = await refreshPullRequestText(options(octokit), {
    revise: async () => { revised = true; return { title: '[Epic] New', body: 'New' }; },
    write: (async () => { written = true; return {}; }) as never,
  });
  assert.equal(result, 'skipped');
  assert.equal(revised, false);
  assert.equal(written, false);
});

test('leaves the title room for its live status slot', async () => {
  let input: any;
  await refreshPullRequestText(options(fakeOctokit({ title: '🔨 feat: t', body: 'Old text' })), { revise: async (i) => { input = i; return null; } });
  assert.equal(input.maxTitleLength, PR_TITLE_MAX_LENGTH - '🔨'.length - 1);
  await refreshPullRequestText(options(fakeOctokit({ title: 'feat: t', body: 'Old text' })), { revise: async (i) => { input = i; return null; } });
  assert.equal(input.maxTitleLength, PR_TITLE_MAX_LENGTH);
});
