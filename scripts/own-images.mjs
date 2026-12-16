#!/usr/bin/env node
/**
 * App and UI images built from a fork, for .github/workflows/own-images.yml.
 *
 *   plan --sha <sha> --owner <owner>
 *       prints the workflow outputs (sha, version, namespace, release_tag)
 *   cli --sha <sha> --owner <owner> --out <dir>
 *       builds the propr-cli package whose launcher manifest names the
 *       built app and UI images, packs it into <dir> and prints tarball=<path>
 *
 * A build is `<package version>-g<short sha>` and is published as
 * ghcr.io/<owner>/propr/{app,ui}. The docs and other images stay the ones
 * the committed launcher manifest names (read from git, because
 * build-images.sh rewrites the working-tree copy). Images are built by
 * scripts/build-images.sh and the package by build-publish.mjs, unchanged.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SHA_PATTERN = /^[0-9a-f]{40}$/;
export const OWN_IMAGES = ['app', 'ui'];

/** `0.9.4` + sha → `0.9.4-g892f1e3`; the `g` keeps an all-digit short sha a valid prerelease. */
export function ownBuildVersion(baseVersion, sha) {
  if (!SHA_PATTERN.test(sha ?? '')) throw new Error(`Expected a full lowercase commit SHA, got '${sha}'`);
  return `${baseVersion}-g${sha.slice(0, 7)}`;
}

/** ghcr.io accepts only lowercase repository names. */
export function ownNamespace(owner) {
  if (!owner) throw new Error('A repository owner is required');
  return `ghcr.io/${owner.toLowerCase()}/propr`;
}

export function ownImageTags(namespace, name, version, sha) {
  return [`${namespace}/${name}:${version}`, `${namespace}/${name}:sha-${sha}`];
}

/**
 * `registry` stays the base value: the launcher probes registry freshness only
 * for images under it, and the agent and docs images stay upstream's. The
 * built app and UI tags are unique per commit, so they need no such probe.
 */
export function ownLauncherManifest(base, { namespace, version, sha }) {
  const images = { ...base.images };
  for (const name of OWN_IMAGES) images[name] = `${namespace}/${name}:${version}`;
  return { ...base, version, git_sha: sha, images };
}

const runGit = args => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' });

/** The launcher manifest as committed at <sha>; build-images.sh rewrites the working-tree file. */
export function committedLauncherManifest(sha, git = runGit) {
  return JSON.parse(git(['show', `${sha}:docker/launcher/manifest.json`]));
}

function readJson(path) {
  return JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));
}

function planFor(sha, owner) {
  const version = ownBuildVersion(readJson('package.json').version, sha);
  return { sha, version, namespace: ownNamespace(owner), release_tag: `own-${version}` };
}

async function buildCli(plan, outDir) {
  const { buildStandalonePackage } = await import('../packages/cli/scripts/build-publish.mjs');
  const manifest = ownLauncherManifest(committedLauncherManifest(plan.sha), plan);
  const { stageDir } = await buildStandalonePackage({ version: plan.version, manifest });
  mkdirSync(outDir, { recursive: true });
  const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', outDir], {
    cwd: stageDir, encoding: 'utf8',
  }));
  return join(outDir, packed[0].filename);
}

async function main(argv) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: { sha: { type: 'string' }, owner: { type: 'string' }, out: { type: 'string' } } });
  const plan = planFor(values.sha, values.owner);
  if (command === 'plan') {
    for (const [key, value] of Object.entries(plan)) console.log(`${key}=${value}`);
  } else if (command === 'cli') {
    if (!values.out) throw new Error('--out <dir> is required');
    const tarball = await buildCli(plan, resolve(values.out));
    console.log(`tarball=${tarball}`);
  } else {
    throw new Error('Usage: own-images.mjs plan|cli --sha <sha> --owner <owner> [--out <dir>]');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
