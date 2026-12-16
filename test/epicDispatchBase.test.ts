import assert from 'node:assert/strict';
import { test } from 'node:test';
import { branchExistsOnGitHub, type Octokit } from '../src/jobs/epicDispatchBase.js';

const answering = (error?: { status: number }) => ({
  request: async () => { if (error) throw Object.assign(new Error('GitHub'), error); return { data: {} }; },
}) as unknown as Octokit;
const repo = { owner: 'acme', repo: 'shop' };

test('a branch GitHub returns exists', async () => {
  assert.equal(await branchExistsOnGitHub(answering(), repo, '12-epic-big'), true);
});

test('a branch GitHub answers 404 for does not exist', async () => {
  assert.equal(await branchExistsOnGitHub(answering({ status: 404 }), repo, '12-epic-big'), false);
});

test('any other GitHub failure counts as the branch existing', async () => {
  assert.equal(await branchExistsOnGitHub(answering({ status: 502 }), repo, '12-epic-big'), true);
});
