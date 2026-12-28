import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the extracted release root is deployable without a checkout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scanny-release-root-'));
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const schema = join(dir, 'schema.json');
    const archive = join(dir, 'scanny-release.tgz');
    const release = join(dir, 'release');
    writeFileSync(schema, '{"tested":true}');
    execFileSync('bash', ['scripts/ci/package-release.sh', sha, schema, archive], {
      env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_SHA: sha },
    });
    mkdirSync(release);
    execFileSync('tar', ['-xzf', archive, '-C', release]);
    const read = path => readFileSync(join(release, path), 'utf8');
    assert.equal(read('artifacts/scanner-dashboard/public/release.txt').trim(), sha);
    const pkg = JSON.parse(read('package.json'));
    assert.deepEqual(JSON.parse(read('artifacts/scanner-dashboard/public/version.json')),
      { product: pkg.release.product, version: pkg.version, from: pkg.release.from, revision: sha });
    assert.equal(read('lib/db/scripts/roles-schema.json'), '{"tested":true}');
    assert.equal(read('railway.json'), read('scripts/ci/railway-api.json'));
    assert.ok(read(JSON.parse(read('railway.json')).build.dockerfilePath));
    assert.ok(read('scripts/ci/smoke.mjs'));
    const runner = read('lib/db/scripts/roles-release.mjs');
    for (const [, file] of runner.matchAll(/migration\('([a-z0-9_]+\.sql)'\)/g)) {
      assert.ok(read('lib/db/migrations/' + file), 'Missing release migration ' + file);
    }
    assert.equal(existsSync(join(release, 'scanny-release.tgz')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('GitHub release rejects both an uncommitted tree and a different event SHA before packing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scanny-release-check-'));
  try {
    const [head, tree] = ['HEAD', 'HEAD^{tree}'].map(ref => execFileSync('git', ['rev-parse', ref], {encoding:'utf8'}).trim());
    const schema = join(dir, 'schema.json'), archive = join(dir, 'release.tgz');
    writeFileSync(schema, '{}');
    for (const [object, event] of [[tree, head], [head, tree]]) {
      const run = spawnSync('bash', ['scripts/ci/package-release.sh', object, schema, archive], {encoding:'utf8', env:{...process.env, GITHUB_ACTIONS:'true', GITHUB_SHA:event}});
      assert.equal(run.status, 1); assert.match(run.stderr, /except the event commit/); assert.equal(existsSync(archive), false);
    }
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
