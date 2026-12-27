import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const origin = 'https://scanny.cash';
const revision = /^[0-9a-f]{40}$/;
const pending = new Set(['WAITING', 'QUEUED', 'INITIALIZING', 'BUILDING', 'DEPLOYING']);
const migration = 'node lib/db/scripts/roles-release.mjs apply';
const inFlight = d => pending.has(d.status) || d.status === 'NEEDS_APPROVAL';
const current = rows => rows.find(d => d.status === 'SUCCESS');
const target = [
  '--project', '411bdb77-88bf-4374-bf43-7fd2c9c42825',
  '--environment', 'f3d7dcf8-f425-4341-8e1a-67a98962ed25',
  '--service', '5dfae435-eb41-440e-8741-9cccc750676f',
];

export function schemaEvidence(message) {
  return message === 'Roles, positions, call intake and outcome schema verified'
    || message === 'Roles, positions, call intake, outcome and Scanny access schema verified';
}

function unchanged(rows, expected) {
  assert.ok(!rows.some(inFlight) && current(rows)?.id === expected, 'Deployment superseded or another upload started');
}

// The protected job holds railway-production through smoke, including on reruns.
export async function release(sha, { head, list, marker, upload, schemaVerified, smoke, report, sleep = delay }) {
  assert.match(sha, revision);
  function checkHead() {
    assert.equal(head(), sha, 'Superseded release. Use the latest reviewed main run.');
  }
  checkHead();
  const deployments = list();
  const message = 'main@' + sha;
  const running = deployments.filter(inFlight);
  const active = current(deployments);
  let id;
  if (running.length) {
    // Never race another writer or infer a packaged release from a native commitHash.
    assert.ok(running.length === 1 && running[0].meta?.message === message,
      'Another Railway deployment is pending. Inspect it before retrying.');
    id = running[0].id;
  } else {
    const live = await marker();
    assert.match(live, revision, 'Cannot determine the live revision');
    if (live === sha || active?.meta?.message === message) {
      assert.ok(active, 'No successful Railway deployment for the live release');
      id = active.id;
    } else {
      // Approval, artifact extraction and registry reads can all outlive a push.
      unchanged(list(), active?.id);
      checkHead();
      id = upload(message); // Never automatically retry an ambiguous write.
    }
  }
  assert.ok(typeof id === 'string' && id.length > 0, 'Missing Railway deployment ID');
  report('Checking Railway deployment ' + id + ' for ' + sha);
  for (let attempt = 0; attempt < 90; attempt++) {
    const rows = list();
    const selected = rows.find(d => d.id === id);
    if (selected?.status === 'SUCCESS') {
      unchanged(rows, id);
      // The CLI may omit the manifest. Require the transaction's post-COMMIT
      // log from this deployment even when the effective command is present.
      const manifest = selected.meta?.serviceManifest;
      const command = manifest?.deploy?.preDeployCommand;
      const configured = command === migration || (Array.isArray(command) && command.length === 1 && command[0] === migration);
      let verified = false;
      for (let poll = 0; poll < 6; poll++) {
        if (schemaVerified(id)) { verified = true; break; }
        await sleep(5000);
      }
      report('Pre-deploy command: ' + (!manifest ? 'not exposed' : configured ? 'matched' : 'mismatch')
        + '. Schema verification log: ' + (verified ? 'confirmed' : 'missing'));
      await smoke(sha);
      assert.ok(!manifest || configured, 'Unexpected effective pre-deploy command');
      assert.ok(verified, 'No successful schema check for this deployment');
      unchanged(list(), id);
      checkHead();
      report('Verified Railway deployment ' + id + ' serving ' + sha);
      return;
    }
    if (selected && !pending.has(selected.status)) {
      throw new Error('Railway deployment ' + id + ' ended in ' + selected.status);
    }
    await sleep(10_000); // The ID may take a few seconds to appear.
  }
  throw new Error('Timed out waiting for Railway deployment ' + id);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { RUNNER_TEMP, GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_REF, GITHUB_STEP_SUMMARY,
    GH_TOKEN, RAILWAY_TOKEN, PATH, HOME } = process.env;
  assert.equal(GITHUB_REPOSITORY, 'scanny-cash/scanny');
  assert.equal(GITHUB_REF, 'refs/heads/main');
  assert.ok(GH_TOKEN && RAILWAY_TOKEN, 'Missing production credentials');
  assert.equal(readFileSync('artifacts/scanner-dashboard/public/release.txt', 'utf8').trim(), GITHUB_SHA);
  assert.deepEqual(JSON.parse(readFileSync('railway.json', 'utf8')).deploy.preDeployCommand, [migration]);
  const cli = (...args) => execFileSync(
    RUNNER_TEMP + '/railway-cli/node_modules/.bin/railway', [...args, ...target, '--json'],
    { env: { HOME, PATH, CI: 'true', RAILWAY_TOKEN }, encoding: 'utf8', timeout: 120_000 },
  );
  const railway = (...args) => JSON.parse(cli(...args));
  await release(GITHUB_SHA, {
    head: () => execFileSync('gh', ['api', 'repos/scanny-cash/scanny/git/ref/heads/main', '--jq', '.object.sha'],
      { env: { HOME, PATH, GH_TOKEN }, encoding: 'utf8', timeout: 30_000 }).trim(),
    list: () => railway('deployment', 'list', '--limit', '20'),
    marker: async () => {
      const r = await fetch(origin + '/release.txt?check=' + Date.now(),
        { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
      assert.equal(r.status, 200, 'Cannot read live release. Check production before retrying.');
      return (await r.text()).trim();
    },
    upload: message => railway('up', '--detach', '--message', message).deploymentId,
    schemaVerified: id => cli('logs', id, '--deployment', '--lines', '10', '--filter', '"schema verified"')
      .trim().split('\n').some(line => line && schemaEvidence(JSON.parse(line).message)),
    smoke: sha => execFileSync(process.execPath, ['scripts/ci/smoke.mjs', origin, sha],
      { env: { HOME, PATH }, stdio: 'inherit' }),
    report: line => {
      console.log(line);
      appendFileSync(GITHUB_STEP_SUMMARY, line + '\n\n');
    },
  });
}
