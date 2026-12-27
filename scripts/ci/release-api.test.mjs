import test from 'node:test';
import assert from 'node:assert/strict';
import { release, schemaEvidence } from './release-api.mjs';

const sha = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const old = { id: 'old', status: 'SUCCESS' };
const row = (status, meta) => ({ id: 'target', status, meta });

function fixture(...history) {
  const uploads = [], checks = [], reports = [];
  let reads = 0;
  const io = {
    head: () => sha,
    list: () => history[Math.min(reads++, history.length - 1)],
    marker: async () => previous,
    schemaVerified: () => true,
    upload: message => { uploads.push(message); return 'target'; },
    smoke: async expected => { checks.push(expected); },
    report: line => reports.push(line),
    sleep: async () => {},
  };
  return { io, uploads, checks, reports, run: () => release(sha, io) };
}

test('uploads once and waits for the returned ID, including delayed visibility', async () => {
  const f = fixture([old], [old], [row('BUILDING'), old], [row('DEPLOYING'), old], [row('SUCCESS')]);
  await f.run();
  assert.deepEqual(f.uploads, ['main@' + sha]);
  assert.deepEqual(f.checks, [sha]);
  assert.match(f.reports.at(-1), /Verified Railway deployment target/);
});

test('an already live SHA still requires smoke and never creates a second deployment', async () => {
  const f = fixture([old]);
  f.io.marker = async () => sha;
  await f.run();
  assert.deepEqual(f.checks, [sha]);
  f.io.smoke = async () => { throw new Error('card host TLS failure'); };
  await assert.rejects(f.run(), /card host TLS failure/);
  assert.deepEqual(f.uploads, []);
});

test('resumes a tagged upload and waits through rollout before smoke', async () => {
  const f = fixture([row('QUEUED', { message: 'main@' + sha })], [row('BUILDING')], [row('SUCCESS')]);
  await f.run();
  assert.deepEqual(f.uploads, []);
  assert.deepEqual(f.checks, [sha]);
});

test('a matching message alone cannot pass smoke or trigger a duplicate upload', async () => {
  const f = fixture([row('SUCCESS', { message: 'main@' + sha })]);
  f.io.smoke = async () => { throw new Error('wrong live revision'); };
  await assert.rejects(f.run(), /wrong live revision/);
  assert.deepEqual(f.uploads, []);
});

test('a native build with the same SHA cannot claim a packaged release', async () => {
  const f = fixture([row('BUILDING', { commitHash: sha })]);
  await assert.rejects(f.run(), /pending/);
  assert.deepEqual(f.uploads, []);
  assert.deepEqual(f.checks, []);
});

test('rejects stale approvals, including a new push during preflight', async () => {
  for (const heads of [[previous], [sha, previous]]) {
    const f = fixture([old]);
    f.io.head = () => heads.shift();
    await assert.rejects(f.run(), /Superseded/);
    assert.deepEqual(f.uploads, []);
  }
});

test('new main during rollout prevents claiming the release is current', async () => {
  const f = fixture([old], [old], [row('SUCCESS')]);
  let current = sha;
  f.io.head = () => current;
  f.io.smoke = async () => { current = previous; };
  await assert.rejects(f.run(), /Superseded/);
  assert.equal(f.uploads.length, 1);
});

test('invalid live markers and ambiguous writes fail closed', async () => {
  const f = fixture([old]);
  f.io.marker = async () => '<html>';
  await assert.rejects(f.run(), /live revision/);
  assert.deepEqual(f.uploads, []);
  f.io.marker = async () => previous;
  f.io.upload = () => { f.uploads.push('unknown'); return undefined; };
  await assert.rejects(f.run(), /deployment ID/);
  assert.equal(f.uploads.length, 1);
});

test('failed, missing, superseded and stuck deployments cannot report success', async () => {
  for (const rows of [[row('FAILED'), old], [row('CRASHED')], [row('SKIPPED')], [row('REMOVED')],
    [row('NEEDS_APPROVAL')], [old], [old, row('SUCCESS')], [row('DEPLOYING')]]) {
    const f = fixture([old], [old], rows);
    await assert.rejects(f.run(), /ended in|Timed out|superseded/);
    assert.deepEqual(f.checks, []);
    assert.equal(f.uploads.length, 1);
  }
});

test('another writer during preflight or smoke invalidates the release', async () => {
  const race = fixture([old], [row('QUEUED'), old]);
  await assert.rejects(race.run(), /another upload/);
  assert.deepEqual(race.uploads, []);
  const changed = fixture([old], [old], [row('SUCCESS')]);
  changed.io.marker = async () => sha;
  await assert.rejects(changed.run(), /superseded/);
  assert.deepEqual(changed.uploads, []);
});

test('one successful ID must have the right migration and a durable verification log', async () => {
  const deployed = preDeployCommand => row('SUCCESS', { serviceManifest: { deploy: { preDeployCommand } } });
  const cmd = ['node lib/db/scripts/roles-release.mjs apply'];
  for (const [command, logged] of [[null, true], [cmd, false], [cmd, true]]) {
    const f = fixture([old], [old], [deployed(command)]);
    let calls = 0;
    f.io.schemaVerified = id => { assert.equal(id, 'target'); return ++calls > 1 && logged; };
    if (command && logged) await f.run();
    else await assert.rejects(f.run(), /pre-deploy command|schema check/);
    assert.deepEqual(f.checks, [sha]);
    assert.equal(f.uploads.length, 1);
  }
});

test('only complete known schema verification messages count as evidence', () => {
  const current = 'Roles, positions, call intake, outcome and Scanny access schema verified';
  assert.equal(schemaEvidence(current), true);
  assert.equal(schemaEvidence('Roles, positions, call intake and outcome schema verified'), true);
  for (const message of [undefined, 'schema verified', 'Roles and positions schema verified',
    'Scanny access schema verified', 'failed: ' + current, current + ' (partial)', current + '\n']) {
    assert.equal(schemaEvidence(message), false);
  }
});
