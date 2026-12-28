// Run the packaged entrypoint against a disposable, populated database.
// This fixture and its offline Discord stub are excluded from the release archive.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const { Client } = createRequire(resolve('lib/db/package.json'))('pg');
const db = new URL(process.env.DATABASE_URL);
assert.ok(db.protocol === 'postgresql:' && db.hostname === '127.0.0.1' && db.username === 'scanny_ci'
  && db.pathname === '/scanny_ci' && !db.search, 'Expected disposable CI Postgres');
const admin = new Client({ connectionString: db.href });
const name = 'release_upgrade_' + process.pid;
const root = mkdtempSync(join(tmpdir(), 'release-upgrade-'));
const read = path => readFileSync(join(root, path), 'utf8');
try {
  execFileSync('tar', ['-xzf', process.argv[2], '-C', root]);
  const config = JSON.parse(read('railway.json'));
  assert.deepEqual(config.deploy.preDeployCommand, ['node lib/db/scripts/roles-release.mjs apply']);
  assert.equal(read('artifacts/scanner-dashboard/public/release.txt').trim(), process.env.GITHUB_SHA);
  assert.ok(read('scripts/ci/release-api.mjs'));
  // Reuse the locked dependency from CI without installing in the archive.
  symlinkSync(resolve('lib/db/node_modules'), join(root, 'lib/db/node_modules'), 'dir');
  await admin.connect();
  const files = readdirSync(join(root, 'lib/db/migrations')).filter(f => f.endsWith('.sql')).sort();
  const baseline = Number(process.env.RELEASE_BASELINE ?? 9);
  assert.ok(Number.isInteger(baseline) && baseline >= 9 && baseline <= files.length);
  for (const level of new Set([7, 9, baseline])) await rehearse(level);
  async function rehearse(level) {
    console.log('Testing upgrade from migration ' + level + ' through ' + files.length);
    await admin.query('CREATE DATABASE ' + name);
    try {
      db.pathname = '/' + name;
      const client = new Client({ connectionString: db.href });
      await client.connect();
      try {
        await client.query(read('lib/db/migrations/0001_scan_display_preferences.sql'));
        await client.query(read('lib/db/migrations/0002_helius_swaps.sql'));
        await client.query(`INSERT INTO scan_display_preferences(scope, fields) VALUES ('legacy', '["keep"]')`);
        for (const table of ['call_outcome_snapshots', 'call_peak_observations']) {
          await client.query('CREATE TABLE ' + table + ' (id integer PRIMARY KEY)');
        }
        const stub = 'globalThis.fetch = async () => Response.json({id:"ci",redirect_uris:["https://scanny.cash/api/admin/auth/discord/callback"]})';
        const apply = () => execFileSync(process.execPath,
          ['--import', 'data:text/javascript,' + encodeURIComponent(stub), 'lib/db/scripts/roles-release.mjs', 'apply'], {
            cwd: root, stdio: 'inherit', timeout: 60_000,
            env: {
              DATABASE_URL: db.href, SESSION_SECRET: 'isolated-test-fixture-session-secret',
              ADMIN_ALLOWED_ORIGINS: 'https://scanny.cash', DISCORD_CLIENT_ID: 'ci',
              DISCORD_BOT_TOKEN: 'fixture', DISCORD_CLIENT_SECRET: 'fixture', TELEGRAM_BOT_TOKEN: 'fixture',
              RAILWAY_PROJECT_ID: '411bdb77-88bf-4374-bf43-7fd2c9c42825',
              RAILWAY_ENVIRONMENT_ID: 'f3d7dcf8-f425-4341-8e1a-67a98962ed25',
              RAILWAY_SERVICE_ID: '5dfae435-eb41-440e-8741-9cccc750676f',
            },
          });
        for (const file of files.slice(2, level)) {
          await client.query(read('lib/db/migrations/' + file));
        }
        const exists = async table => (await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [table])).rows[0].present;
        for (const table of ['scanny_access_events', 'scanny_requests', 'scanny_provider_starts']) {
          assert.equal(await exists(table), level >= 9);
        }
        assert.equal(await exists('wallet_change_requests'), level >= 10);
        await client.query("INSERT INTO user_wallet_links(provider,provider_user_id,wallet_address) VALUES ('discord','test','fixture')");
        if (level === 7) apply();
        await client.query("INSERT INTO scanny_access_events(subject,banned,actor,reason) VALUES ('fixture',false,'test','replay')");
        await client.query("INSERT INTO scanny_requests(delivery,sender,mint,action) VALUES ('fixture','test','test','refresh')");
        await client.query("INSERT INTO scanny_provider_starts(lane,community,principal,started_at) VALUES ('read','test','fixture',now())");
        if (level === 9) apply();
        await client.query("INSERT INTO wallet_change_requests(provider,subject,previous,replacement,decision,actor,reason) VALUES ('discord','fixture','old','new','reject','discord:team','test')");
        if (level >= 10) apply();
        apply();
        assert.deepEqual((await client.query("SELECT decision,actor,reason FROM wallet_change_requests")).rows,
          [{ decision: "reject", actor: "discord:team", reason: "test" }]);
        assert.deepEqual((await client.query('SELECT lane,community,principal FROM scanny_provider_starts')).rows,
          [{lane:'read', community:'test', principal:'fixture'}]);
        assert.deepEqual((await client.query('SELECT subject,banned,actor,reason FROM scanny_access_events')).rows,
          [{subject:'fixture', banned:false, actor:'test', reason:'replay'}]);
        assert.deepEqual((await client.query('SELECT delivery,sender,mint,action FROM scanny_requests')).rows,
          [{delivery:'fixture', sender:'test', mint:'test', action:'refresh'}]);
        assert.deepEqual((await client.query("SELECT fields FROM scan_display_preferences WHERE scope='legacy'")).rows, [{fields:['keep']}]);
        assert.deepEqual((await client.query('SELECT wallet_address FROM user_wallet_links')).rows, [{wallet_address:'fixture'}]);
      } finally { await client.end(); }
    } finally { await admin.query('DROP DATABASE ' + name); }
  }
} finally {
  await admin.end();
  rmSync(root, {recursive:true, force:true});
}
