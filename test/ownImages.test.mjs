import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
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

test('the launcher manifest points app and ui at the built images and keeps the rest', () => {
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
    registry: 'ghcr.io/o/propr',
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
