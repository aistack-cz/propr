import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  committedLauncherManifest,
  ownBuildVersion,
  ownImageTags,
  ownLauncherManifest,
  ownNamespace,
} from '../scripts/own-images.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const SHA = '892f1e3f2' + 'a'.repeat(31);

test('the build version is the package version plus the short commit', () => {
  assert.equal(ownBuildVersion('0.9.4', SHA), '0.9.4-g892f1e3');
});

test('an all-digit short commit with a leading zero stays a valid prerelease', () => {
  assert.equal(ownBuildVersion('0.9.4', '0123456' + 'a'.repeat(33)), '0.9.4-g0123456');
});

test('the build version needs a full lowercase commit', () => {
  assert.throws(() => ownBuildVersion('0.9.4', 'abc'));
  assert.throws(() => ownBuildVersion('0.9.4', SHA.toUpperCase()));
});

test('the namespace is lowercased for ghcr.io', () => {
  assert.equal(ownNamespace('My-Org'), 'ghcr.io/my-org/propr');
  assert.throws(() => ownNamespace(''));
});

test('each image gets a version tag and a commit tag', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(ownImageTags('ghcr.io/o/propr', 'app', '0.9.4-gaaaaaaa', sha), [
    'ghcr.io/o/propr/app:0.9.4-gaaaaaaa',
    `ghcr.io/o/propr/app:sha-${sha}`,
  ]);
});

test('the launcher manifest points app and ui at the built images and keeps the rest, registry included', () => {
  const base = {
    version: '0.9.4',
    git_sha: 'x',
    registry: 'propr',
    images: {
      app: 'propr/app:0.9.4',
      ui: 'propr/ui:0.9.4',
      docs: 'propr/docs:0.9.4',
      agent: 'propr/agent:0.9.4',
      redis: 'redis:7-alpine',
      extra: 'e:1',
    },
  };
  const snapshot = structuredClone(base);
  const manifest = ownLauncherManifest(base, { namespace: 'ghcr.io/o/propr', version: '0.9.4-g892f1e3', sha: SHA });
  assert.deepEqual(manifest, {
    version: '0.9.4-g892f1e3',
    git_sha: SHA,
    // The launcher checks freshness only under `registry`; keeping `propr`
    // keeps the agent and docs images re-pulled when they change upstream.
    registry: 'propr',
    images: {
      app: 'ghcr.io/o/propr/app:0.9.4-g892f1e3',
      ui: 'ghcr.io/o/propr/ui:0.9.4-g892f1e3',
      docs: 'propr/docs:0.9.4',
      agent: 'propr/agent:0.9.4',
      redis: 'redis:7-alpine',
      extra: 'e:1',
    },
  });
  assert.deepEqual(base, snapshot);
});

test('the checked-in launcher manifest changes only in app and ui', () => {
  const base = JSON.parse(read('docker/launcher/manifest.json'));
  const manifest = ownLauncherManifest(base, { namespace: 'ghcr.io/o/propr', version: '1.0.0-gaaaaaaa', sha: 'a'.repeat(40) });
  const changed = Object.keys(base.images).filter(key => manifest.images[key] !== base.images[key]);
  assert.deepEqual(changed.sort(), ['app', 'ui']);
  assert.deepEqual(Object.keys(manifest.images).sort(), Object.keys(base.images).sort());
});

test('plan prints the workflow outputs', () => {
  const script = fileURLToPath(new URL('../scripts/own-images.mjs', import.meta.url));
  const version = JSON.parse(read('package.json')).version;
  const output = execFileSync(process.execPath, [script, 'plan', '--sha', SHA, '--owner', 'O'], { encoding: 'utf8' });
  assert.deepEqual(output.trim().split('\n'), [
    `sha=${SHA}`,
    `version=${version}-g892f1e3`,
    'namespace=ghcr.io/o/propr',
    `release_tag=own-${version}-g892f1e3`,
  ]);
});

test('the workflow is started by hand and never publishes from upstream', async () => {
  const { parse } = await import('yaml');
  const workflow = parse(read('.github/workflows/own-images.yml'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.on.workflow_dispatch.inputs.ref.default, 'main');
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const jobs = Object.values(workflow.jobs);
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.match(job.if, /github\.repository != 'integry\/propr'/);
  assert.equal(job['runs-on'], 'ubuntu-24.04');
  assert.deepEqual(job.permissions, { contents: 'write', packages: 'write' });

  const runs = job.steps.map(step => step.run ?? '').join('\n');
  assert.match(runs, /build-images\.sh --sha-only --only app,ui --platform linux\/amd64/);
  assert.match(runs, /own-images\.mjs plan/);
  assert.match(runs, /own-images\.mjs cli/);
  assert.match(runs, /--clobber/);
  assert.match(runs, /--prerelease/);
  assert.match(runs, /--password-stdin/);
  const text = read('.github/workflows/own-images.yml');
  assert.doesNotMatch(text, /docker\.io|DOCKERHUB_TOKEN|DOCKERHUB_USERNAME/);
  for (const step of job.steps.filter(step => step.uses)) {
    assert.match(step.uses, /@[0-9a-f]{40}$/, `${step.uses} must be pinned to a commit`);
  }
});

test('the CLI starts from the committed launcher manifest, not the working tree', () => {
  const calls = [];
  const git = args => { calls.push(args); return '{"version":"1.0.0","images":{"agent":"propr/agent:1.0.0"}}'; };
  const manifest = committedLauncherManifest('a'.repeat(40), git);
  assert.deepEqual(calls, [['show', `${'a'.repeat(40)}:docker/launcher/manifest.json`]]);
  assert.deepEqual(manifest, { version: '1.0.0', images: { agent: 'propr/agent:1.0.0' } });
});

test('the workflow fails on a failed pipe and keeps build logs out of the outputs', async () => {
  const { parse } = await import('yaml');
  const workflow = parse(read('.github/workflows/own-images.yml'));
  assert.equal(workflow.defaults?.run?.shell, 'bash');
  const [job] = Object.values(workflow.jobs);
  const index = pattern => job.steps.findIndex(step => pattern.test(step.run ?? ''));
  const cli = job.steps[index(/own-images\.mjs cli/)];
  assert.doesNotMatch(cli.run, /\|\s*tee -a "\$GITHUB_OUTPUT"/);
  assert.match(cli.run, /grep '\^tarball=' .*>> "\$GITHUB_OUTPUT"/);
  assert.ok(index(/own-images\.mjs cli/) < index(/build-images\.sh/), 'the CLI is built before build-images.sh rewrites the launcher manifest');
});
