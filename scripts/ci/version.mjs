import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const read = () => JSON.parse(readFileSync('package.json', 'utf8'));
const scanny = '883fd230869a79d01bdf660f5dd50479a1d964e3';
const migrations = 'lib/db/migrations';

function parts(version) {
  assert.ok(typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version),
    'Expected a stable version like 1.0.1');
  const result = version.split('.').map(Number);
  assert.ok(result.every(Number.isSafeInteger), 'Invalid version number');
  return result;
}

export function validate(pkg, previous, branch) {
  const { version, release } = pkg;
  const next = parts(version), prior = parts(previous);
  const index = next.findIndex((value, i) => value !== prior[i]);
  assert.ok(index >= 0 && next[index] > prior[index], 'Choose a newer version than main');
  assert.equal(release?.product, 'Connie');
  assert.equal(release.from, previous, 'Upgrade must start at the main release');
  // Preserve the existing PR through the Scanny to Connie transition.
  const transition = previous === '0.2.5' && version === '1.0.0' && branch === 'release/beta-0.2.6';
  if (branch !== undefined && !transition) assert.equal(branch, 'release/v' + version, 'Use one release/vX.Y.Z branch');
}

export function marker(pkg, revision) {
  validate(pkg, pkg.release.from);
  assert.match(revision, /^[a-f0-9]{40}$/);
  return { product: pkg.release.product, version: pkg.version, from: pkg.release.from, revision };
}

function start(version) {
  assert.equal(git('status', '--porcelain'), '', 'Commit or stash local work first');
  git('fetch', 'origin', 'refs/heads/main:refs/remotes/origin/main');
  assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'origin/main'), 'Start at current origin/main');
  const pkg = read();
  pkg.release.from = pkg.version;
  pkg.version = version;
  validate(pkg, pkg.release.from);
  const branch = 'release/v' + version;
  for (const line of git('ls-remote', '--heads', 'origin', 'refs/heads/release/*').split('\n').filter(Boolean)) {
    const [tip, ref] = line.split('\t');
    assert.notEqual(ref, 'refs/heads/' + branch, 'Version branch exists. Resume it instead.');
    try { git('merge-base', '--is-ancestor', tip, 'HEAD'); }
    catch { throw Error('Check the outstanding version branch before starting another: ' + ref); }
  }
  git('switch', '--no-track', '-c', branch, 'origin/main');
  writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
  console.log('Prepared ' + branch + ' locally. Review package.json before committing.');
}

function check(ci) {
  const pkg = read();
  const event = process.env.GITHUB_EVENT_NAME;
  const localBranch = ci ? undefined : git('branch', '--show-current');
  const base = git('rev-parse', ci || localBranch === 'main' ? 'HEAD^1' : 'origin/main');
  const previous = base === scanny ? '0.2.5' : JSON.parse(git('show', base + ':package.json')).version;
  const branch = ci ? (event === 'pull_request' ? process.env.GITHUB_HEAD_REF ?? '' : undefined)
    : localBranch === 'main' ? undefined : localBranch;
  validate(pkg, previous, branch);
  const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
  const prior = git('ls-tree', '--name-only', base + ':' + migrations).split('\n').filter(name => name.endsWith('.sql'));
  assert.deepEqual(files.slice(0, prior.length), prior, 'Only append new migrations');
  const runner = readFileSync('lib/db/scripts/roles-release.mjs', 'utf8');
  for (const [i, file] of files.entries()) {
    assert.ok(/^\d{4}_[a-z0-9_]+\.sql$/.test(file) && Number(file.slice(0, 4)) === i + 1, 'Check migration order: ' + file);
    if (i < prior.length) assert.equal(git('hash-object', migrations + '/' + file),
      git('rev-parse', base + ':' + migrations + '/' + file), 'Released SQL changed: ' + file);
    if (i >= 2) assert.ok(runner.includes("migration('" + file + "')"), 'Register migration in the packaged runner: ' + file);
  }
  const summary = 'Connie ' + pkg.version + ' from ' + previous + ' · schema ' + prior.length + ' → ' + files.length;
  console.log(summary);
  if (ci) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'baseline=' + prior.length + '\nversion=' + pkg.version + '\n');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## ' + summary + '\n\nRevision `' + git('rev-parse', 'HEAD') + '`\n');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , mode, version] = process.argv;
  if (mode === 'start') start(version);
  else if (mode === 'ci' || mode === 'check') check(mode === 'ci');
  else if (mode === 'stamp') console.log(JSON.stringify(marker(read(), version)));
  else throw Error('Expected start, check, ci or stamp');
}
