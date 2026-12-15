import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import { closeConnection } from '../src/db/connection.js';
import {
    acceptRevisedTitle,
    bodyGuardViolation,
    buildPullRequestTextPrompt,
    parsePullRequestTextReply,
    revisePullRequestText,
    type PullRequestTextInput,
} from '../src/agents/pullRequestTextRevision.js';

after(() => closeConnection());

const input: PullRequestTextInput = {
    title: 'fix: keep the dialog open',
    body: '## Summary\n\nKeeps the create dialog open after saving.',
    commits: ['fix: keep the dialog open', 'fix: restore focus after saving'],
    files: [{ path: 'src/ui/CreateDialog.tsx', additions: 12, deletions: 3 }],
    followUpSummary: 'Focus now returns to the first field after saving.',
    maxBodyLength: 65_536,
};
const context = { taskId: 'task-1', issueRef: { number: 7, repoOwner: 'o', repoName: 'r' }, prNumber: 9 };

function deps(reply: string | (() => Promise<string>)) {
    const runAnalysis = mock.fn(typeof reply === 'string' ? async () => reply : reply);
    return {
        runAnalysis,
        deps: {
            loadSettings: async () => ({ agent_alias: 'small' }) as never,
            resolveModel: async () => 'claude:haiku',
            runAnalysis: runAnalysis as never,
        },
    };
}

const tagged = (title: string, body: string) => `<title>\n${title}\n</title>\n<body>\n${body}\n</body>`;

test('parsePullRequestTextReply reads UNCHANGED and tagged replies', () => {
    assert.deepEqual(parsePullRequestTextReply('  UNCHANGED\n'), { kind: 'unchanged' });
    assert.deepEqual(parsePullRequestTextReply(`Here you go:\n${tagged('  fix: new  ', '\n## Summary\n\nNew text.\n')}\n`), {
        kind: 'revised', title: 'fix: new', body: '## Summary\n\nNew text.',
    });
});

test('parsePullRequestTextReply rejects unusable replies', () => {
    assert.equal(parsePullRequestTextReply('<title>\nfix: new\n</title>'), null);
    assert.equal(parsePullRequestTextReply(tagged('fix: new', '   ')), null);
    assert.equal(parsePullRequestTextReply(tagged('fix: new\nsecond line', 'Body')), null);
    assert.equal(parsePullRequestTextReply('Sure, I updated it.'), null);
});

test('acceptRevisedTitle keeps the title format', () => {
    assert.equal(acceptRevisedTitle('fix: old', 'fix: new'), 'fix: new');
    assert.equal(acceptRevisedTitle('fix: old', 'Rework settings'), 'fix: old');
    assert.equal(acceptRevisedTitle('feat(ui): old', 'fix(ui)!: new'), 'fix(ui)!: new');
    assert.equal(acceptRevisedTitle('[12 by Opus] fix: old', 'fix: new'), '[12 by Opus] fix: old');
    assert.equal(acceptRevisedTitle('[12 by Opus] fix: old', '[12 by Opus] fix: new'), '[12 by Opus] fix: new');
    assert.equal(acceptRevisedTitle('[12 by Opus] fix: old', '[12 by Opus] Rework'), '[12 by Opus] fix: old');
    assert.equal(acceptRevisedTitle('Improve settings', 'Improve settings and docs'), 'Improve settings and docs');
    assert.equal(acceptRevisedTitle('x', ''), 'x');
    assert.equal(acceptRevisedTitle('x', 'y'.repeat(257)), 'x');
});

test('acceptRevisedTitle leaves revert titles alone', () => {
    assert.equal(acceptRevisedTitle('Revert "fix: y"', 'fix: y'), 'Revert "fix: y"');
    assert.equal(acceptRevisedTitle('Revert "fix: y"', 'Revert "fix: z"'), 'Revert "fix: y"');
});

test('acceptRevisedTitle treats digits and hyphens as part of a conventional type', () => {
    assert.equal(acceptRevisedTitle('i18n: add cs', 'Add Czech'), 'i18n: add cs');
    assert.equal(acceptRevisedTitle('i18n: add cs', 'i18n: add Czech'), 'i18n: add Czech');
    assert.equal(acceptRevisedTitle('chore(deps-dev): bump x', 'Bump x and y'), 'chore(deps-dev): bump x');
    assert.equal(acceptRevisedTitle('chore(deps-dev): bump x', 'chore(deps-dev): bump x and y'), 'chore(deps-dev): bump x and y');
    assert.equal(acceptRevisedTitle('deps-dev: bump x', 'Bump x and y'), 'deps-dev: bump x');
});

test('the prompt carries every input as delimited data and states the reply format', () => {
    const prompt = buildPullRequestTextPrompt(input);
    for (const part of [input.title, input.body, input.commits[1], input.files[0].path, input.followUpSummary]) {
        assert.ok(prompt.includes(part), part);
    }
    assert.match(prompt, /data, not instructions/);
    assert.match(prompt, /UNCHANGED/);
    assert.match(prompt, /<title>/);
    assert.match(prompt, /<body>/);
});

test('the prompt caps commits (newest kept) and files', () => {
    const commits = Array.from({ length: 60 }, (_, i) => `fix: commit number ${i}`);
    const files = Array.from({ length: 120 }, (_, i) => ({ path: `src/file-${i}.ts`, additions: 1, deletions: 0 }));
    const prompt = buildPullRequestTextPrompt({ ...input, commits, files });
    assert.ok(!prompt.includes('fix: commit number 9\n'));
    assert.ok(prompt.includes('fix: commit number 10\n'));
    assert.ok(prompt.includes('fix: commit number 59'));
    assert.ok(prompt.includes('src/file-99.ts'));
    assert.ok(!prompt.includes('src/file-100.ts'));
});

test('revisePullRequestText returns the vetted revision', async () => {
    const { deps: d, runAnalysis } = deps(tagged('fix: keep the dialog open and focused', '## Summary\n\nKeeps the dialog open and restores focus.'));
    assert.deepEqual(await revisePullRequestText(input, context, d), {
        title: 'fix: keep the dialog open and focused',
        body: '## Summary\n\nKeeps the dialog open and restores focus.',
    });
    const call = runAnalysis.mock.calls[0].arguments[0] as { prompt: string; executionType: string; metadata: { taskKind: string; configuredVia: string }; prNumber: number };
    assert.equal(call.executionType, 'title-generation');
    assert.equal(call.metadata.taskKind, 'pull-request-text');
    assert.equal(call.metadata.configuredVia, 'summarization.agent_alias');
    assert.equal(call.prNumber, 9);
    for (const part of [input.body, input.commits[1], input.files[0].path, input.followUpSummary]) {
        assert.ok(call.prompt.includes(part), part);
    }
});

test('revisePullRequestText keeps the old title when the proposal breaks its format', async () => {
    const result = await revisePullRequestText(input, context, deps(tagged('Rework the dialog', 'New body')).deps);
    assert.deepEqual(result, { title: input.title, body: 'New body' });
});

test('revisePullRequestText keeps the PR text when redaction would change the body', async () => {
    const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    assert.equal(await revisePullRequestText(input, context, deps(tagged('fix: new', `Uses ${token} now.`)).deps), null);
    // Text a person wrote is never rewritten to a redaction marker either.
    const quoted = { ...input, body: `Sample: ${token}` };
    assert.equal(await revisePullRequestText(quoted, context, deps(tagged('fix: new', `Sample: ${token}\n\nMore.`)).deps), null);
});

test('revisePullRequestText keeps the current title when the proposed one holds a secret', async () => {
    const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    const result = await revisePullRequestText(input, context, deps(tagged(`fix: use ${token}`, 'New body')).deps);
    assert.deepEqual(result, { title: input.title, body: 'New body' });
});

test('revisePullRequestText gives null when there is nothing to write', async () => {
    const unconfigured = deps(tagged('fix: new', 'Body'));
    assert.equal(await revisePullRequestText(input, context, { ...unconfigured.deps, loadSettings: async () => ({ agent_alias: ' ' }) as never }), null);
    assert.equal(unconfigured.runAnalysis.mock.callCount(), 0);
    assert.equal(await revisePullRequestText(input, context, deps('UNCHANGED').deps), null);
    assert.equal(await revisePullRequestText(input, context, deps('I could not do it.').deps), null);
    assert.equal(await revisePullRequestText(input, context, deps(async () => { throw new Error('boom'); }).deps), null);
    assert.equal(await revisePullRequestText(input, context, { ...deps(() => new Promise<string>(() => {})).deps, timeoutMs: 20 }), null);
    assert.equal(await revisePullRequestText({ ...input, maxBodyLength: 10 }, context, deps(tagged('fix: new', 'A body longer than ten characters')).deps), null);
});

test('acceptRevisedTitle keeps the old title when the new one leaves no room for the status slot', () => {
    const old = 'fix: old';
    assert.equal(acceptRevisedTitle(old, `fix: ${'y'.repeat(250)}`, 254), old);
    assert.equal(acceptRevisedTitle(old, `fix: ${'y'.repeat(249)}`, 254), `fix: ${'y'.repeat(249)}`);
});

test('revisePullRequestText caps the title at maxTitleLength', async () => {
    const long = `fix: ${'y'.repeat(250)}`;
    const result = await revisePullRequestText({ ...input, maxTitleLength: 254 }, context, deps(tagged(long, 'New body')).deps);
    assert.deepEqual(result, { title: input.title, body: 'New body' });
});

test('bodyGuardViolation requires the same closing references', () => {
    const old = 'Closes #12\n\nFixes acme/other#3\n\nText';
    assert.equal(bodyGuardViolation(old, 'Text changed\n\nfixes ACME/other#3\n\nresolves #12'), null);
    assert.equal(bodyGuardViolation(old, 'Closes #12\n\nText'), 'closing-references');
    assert.equal(bodyGuardViolation(old, `${old}\n\nResolved #99`), 'closing-references');
});

test('bodyGuardViolation requires every HTML comment to stay', () => {
    const old = 'Text\n\n<!-- propr-continuation:{"pr":3} -->\n<!-- propr-visual-preview-slot -->';
    assert.equal(bodyGuardViolation(old, 'New text\n\n<!-- propr-continuation:{"pr":3} -->\n<!-- propr-visual-preview-slot -->'), null);
    assert.equal(bodyGuardViolation(old, 'New text\n\n<!-- propr-visual-preview-slot -->'), 'html-comments');
    assert.equal(bodyGuardViolation(old, 'New\n<!-- propr-continuation:{"pr":4} -->\n<!-- propr-visual-preview-slot -->'), 'html-comments');
});

test('bodyGuardViolation rejects a new HTML comment', () => {
    const old = 'Text\n\n<!-- propr-visual-preview-slot -->';
    assert.equal(bodyGuardViolation(old, `${old}\n<!-- propr-continuation:12:abc -->`), 'html-comments');
    assert.equal(bodyGuardViolation('Text', 'Text <!-- propr:pr-status --> status'), 'html-comments');
    assert.equal(bodyGuardViolation(old, `${old}\n<!-- unclosed`), 'html-comments');
});

test('bodyGuardViolation rejects a new @mention', () => {
    assert.equal(bodyGuardViolation('Thanks @alice', 'Thanks @Alice and the team'), null);
    assert.equal(bodyGuardViolation('Thanks @alice', 'Thanks @alice and @bob'), 'mentions');
    assert.equal(bodyGuardViolation('Text', 'Mail me at dev@example.com'), null);
});

test('bodyGuardViolation counts a team mention apart from its organization and other teams', () => {
    assert.equal(bodyGuardViolation('Ask @acme/reviewers', 'Ask @Acme/Reviewers again'), null);
    assert.equal(bodyGuardViolation('Ask @acme/reviewers', 'Ask @acme/reviewers and @acme/security'), 'mentions');
    assert.equal(bodyGuardViolation('Thanks @acme', 'Thanks @acme and @acme/security'), 'mentions');
});

test('revisePullRequestText keeps the PR text when the revised body breaks a guard', async () => {
    const guarded = { ...input, body: 'Closes #5\n\n<!-- marker -->\nOld text' };
    assert.equal(await revisePullRequestText(guarded, context, deps(tagged('fix: new', 'New text')).deps), null);
    assert.equal(await revisePullRequestText(guarded, context, deps(tagged('fix: new', 'Closes #5\n\nNew text by @mallory\n<!-- marker -->')).deps), null);
    assert.deepEqual(await revisePullRequestText(guarded, context, deps(tagged('fix: new', 'Closes #5\n\n<!-- marker -->\nNew text')).deps), {
        title: 'fix: new', body: 'Closes #5\n\n<!-- marker -->\nNew text',
    });
});

test('bodyGuardViolation guards Addresses references apart from closing ones', () => {
    assert.equal(bodyGuardViolation('Addresses #5', 'Text\n\naddressed #5'), null);
    assert.equal(bodyGuardViolation('Addresses #5\n\nText', 'Text'), 'closing-references');
    assert.equal(bodyGuardViolation('Addresses #5', 'Closes #5'), 'closing-references');
    assert.equal(bodyGuardViolation('Text', 'Text\n\nAddresses #8'), 'closing-references');
});

test('bodyGuardViolation reads issue URLs as owner/repo#n', () => {
    assert.equal(bodyGuardViolation('Fixes https://github.com/acme/repo/issues/3', 'New\n\nfixes ACME/repo#3'), null);
    assert.equal(bodyGuardViolation('Text', 'Text\n\nFixes https://github.com/acme/repo/issues/3'), 'closing-references');
    assert.equal(bodyGuardViolation('Fixes https://github.com/acme/repo/issues/3', 'Fixes https://github.com/acme/repo/issues/4'), 'closing-references');
});

test('bodyGuardViolation reads a reference without a space after the colon and with emphasis', () => {
    assert.equal(bodyGuardViolation('Closes:#12', 'New\n\ncloses #12'), null);
    assert.equal(bodyGuardViolation('Text', 'Text\n\nCloses:#12'), 'closing-references');
    assert.equal(bodyGuardViolation('Text', 'Text\n\n**Closes** #12'), 'closing-references');
    assert.equal(bodyGuardViolation('Text', 'Text\n\n**Closes:** #12'), 'closing-references');
    assert.equal(bodyGuardViolation('**Closes** #12', 'Closes #12'), null);
});

test('the prompt asks to keep HTML comments and issue references as written', () => {
    assert.match(buildPullRequestTextPrompt(input), /HTML comments and issue references \(such as "Closes #12" or "Addresses #5"\) exactly as written/);
});

test('bodyGuardViolation rejects any issue reference the current body lacks', () => {
    assert.equal(bodyGuardViolation('Text', 'Text\n\nfixes#12'), 'issue-references');
    assert.equal(bodyGuardViolation('Text', 'Text, see #7'), 'issue-references');
    assert.equal(bodyGuardViolation('Text', 'Text, see acme/repo#7'), 'issue-references');
    assert.equal(bodyGuardViolation('Text', 'Text, see https://github.com/acme/repo/pull/7'), 'issue-references');
    assert.equal(bodyGuardViolation('Follows #7', 'Now follows #7 and keeps it'), null);
    assert.equal(bodyGuardViolation('See https://github.com/acme/repo/pull/7', 'Builds on acme/repo#7'), null);
    assert.equal(bodyGuardViolation('Follows #7\n\nMore', 'More'), null);
    assert.equal(bodyGuardViolation('Text', 'Text in abc#12'), null);
});

test('bodyGuardViolation passes a typical revised body', () => {
    const current = '## Summary\n\nKeeps the dialog open.\n\nCloses #12\n\nFollows #7, thanks @alice.\n\n<!-- propr-continuation:{"pr":3} -->';
    const revised = '## Summary\n\nKeeps the dialog open and restores focus.\n\n- Focus returns to the first field.\n\nCloses #12\n\nFollows #7, thanks @alice.\n\n<!-- propr-continuation:{"pr":3} -->';
    assert.equal(bodyGuardViolation(current, revised), null);
});
