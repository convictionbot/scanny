import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
