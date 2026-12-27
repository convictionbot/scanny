import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Some integration suites write data. A developer's exported DATABASE_URL must not suffice.
const db = new URL(process.env.DATABASE_URL || 'about:blank');
if (db.protocol !== 'postgresql:' || db.hostname !== '127.0.0.1' || db.pathname !== '/scanny_ci' || db.username !== 'scanny_ci' || db.search) {
  throw new Error('test:ci requires the disposable loopback scanny_ci database and user');
}
const dir = mkdtempSync(join(tmpdir(), 'scanny-vitest-'));
try {
  const report = join(dir, 'report.json');
  const run = spawnSync('pnpm', ['exec', 'vitest', 'run', '--no-file-parallelism', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`], {
    stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test', SCANNY_TEST_SWAP_DB: '1', SCANNY_TEST_DATABASE_URL: db.href },
  });
  if (run.error) throw run.error;
  if (run.status !== 0) process.exitCode = run.status || 1;
  else {
    const result = JSON.parse(readFileSync(report, 'utf8'));
    if (!result.numTotalTests || result.numPassedTests !== result.numTotalTests) throw new Error('CI requires every discovered test to pass; check skipped, pending or todo tests');
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
