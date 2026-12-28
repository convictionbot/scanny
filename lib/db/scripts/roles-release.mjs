// Apply only this release's DDL. Never synchronize the whole production schema.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { checkLaunchSettings } from './check-launch-settings.mjs';

const names = ['call_previews','community_feature_settings','monetized_feed_settings','monetized_feed_outbox','scanny_access_events','scanny_provider_starts','scanny_requests','telegram_community_link_challenges','telegram_community_links','telegram_login_challenges','telegram_position_link_challenges','user_wallet_link_challenges','user_wallet_links','user_wallet_trades','user_wallet_watcher_state','wallet_change_requests'].sort();
const outcomeTables = ['call_outcome_snapshots', 'call_peak_observations'];
const outcomeColumns = ['source', 'pair_address', 'market_cap_basis', 'quote_quality'];
async function migration(file) {
  const sql = await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8');
  const ddl = sql.replace(/^\s*--[^\n]*$/gm, '').trim().match(/^BEGIN;([\s\S]+)COMMIT;$/i)?.[1];
  assert.ok(ddl, 'Expected explicit transaction boundaries in ' + file);
  return ddl;
}
const body = await migration('0003_roles_positions.sql') + '\n' + await migration('0004_call_previews.sql') + '\n' + await migration('0006_telegram_login.sql') + '\n' + await migration('0007_monetized_feed_mirror.sql') + '\n' + await migration('0008_scanny_access.sql') + '\n' + await migration('0009_provider_starts.sql') + '\n' + await migration('0010_wallet_changes.sql');
assert.ok(body && !/\b(?:drop|truncate|delete|alter|commit|rollback|update|insert)\b/i.test(body), 'Expected an additive CREATE-only migration with explicit transaction boundaries');
for (const statement of body.split(';').map(s => s.trim()).filter(Boolean)) {
  const table = /^CREATE TABLE IF NOT EXISTS "(\w+)"\s*\(/i.exec(statement)?.[1]
    ?? /^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "\w+" ON "(\w+)" USING btree /i.exec(statement)?.[1];
  assert.ok(table && names.includes(table), 'Unexpected statement or table in release SQL');
}
// Preserve the CREATE-only gate above. The only permitted change to an
// existing table is this exact list of nullable, default-free text columns.
const provenance = await migration('0005_outcome_provenance.sql');
const additions = outcomeColumns.map(column => 'ADD COLUMN IF NOT EXISTS ' + column + ' text').join(', ');
assert.deepEqual(provenance.trim().replace(/\s+/g, ' ').split('; ').map(sql => sql.replace(/;$/, '')),
  outcomeTables.map(table => 'ALTER TABLE ' + table + ' ' + additions),
  'Unexpected outcome migration');
const connect = async url => {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 20000, lock_timeout: 5000 });
  await c.connect(); return c;
};
async function catalog(c) {
  const tables = (await c.query(`select tablename from pg_tables where schemaname='public' and tablename=any($1) order by tablename`, [names])).rows.map(r => r.tablename);
  assert.deepEqual(tables, names, 'Missing release tables');
  const columns = (await c.query(`select table_name,column_name,data_type,is_nullable,column_default from information_schema.columns where table_schema='public' and table_name=any($1) order by table_name,column_name`, [names])).rows;
  const indexes = (await c.query(`select tablename,indexname,indexdef from pg_indexes where schemaname='public' and tablename=any($1) order by tablename,indexname`, [names])).rows;
  const constraints = (await c.query(`select t.relname,c.conname,pg_get_constraintdef(c.oid) as definition from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='public' and t.relname=any($1) and c.contype in ('c','p','u','f','x') order by t.relname,c.conname`, [names])).rows;
  const evidence = (await c.query(`select table_name,column_name,data_type,is_nullable,column_default
    from information_schema.columns where table_schema='public' and table_name=any($1)
    and column_name=any($2) order by table_name,column_name`, [outcomeTables, outcomeColumns])).rows;
  assert.equal(evidence.length, outcomeTables.length * outcomeColumns.length, 'Missing evidence columns');
  return {columns,indexes,constraints,evidence};
}
async function apply(c, expected) {
  await c.query('BEGIN');
  try {
    await c.query('SET LOCAL search_path TO public, pg_catalog');
    await c.query("select pg_advisory_xact_lock(hashtext('scanny:0003_roles_positions'))");
    await c.query(body);
    await c.query(provenance);
    assert.deepEqual(await catalog(c), expected, 'Migrated schema differs from the tested release; rolling back');
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; }
}
const mode = process.argv[2];
const db = new URL(process.env.DATABASE_URL || 'about:blank');
if (mode === 'verify') {
  assert.ok(db.protocol === 'postgresql:' && db.hostname === '127.0.0.1' && db.pathname === '/scanny_ci' && db.username === 'scanny_ci' && !db.search, 'Expected isolated loopback CI database');
  const reference = await connect(db.href);
  try {
    const expected = await catalog(reference);
    // CREATE DATABASE fails closed if a previous run owns this name. Never drop a pre-existing DB.
    const name = `scanny_migration_ci_${process.pid}`;
    await reference.query(`CREATE DATABASE ${name}`);
    try {
      const other = new URL(db); other.pathname = `/${name}`;
      const trial = await connect(other.href);
      try {
        // Model the two prerequisite tables before 0005. Verify that unknown
        // historical evidence stays NULL through both migration and replay.
        for (const table of outcomeTables) {
          await trial.query(`CREATE TABLE ${table} (id integer PRIMARY KEY); INSERT INTO ${table} VALUES (1)`);
        }
        await apply(trial, expected);
        await apply(trial, expected);
        for (const table of outcomeTables) {
          assert.deepEqual((await trial.query(`SELECT * FROM ${table}`)).rows,
            [{ id: 1, source: null, pair_address: null, market_cap_basis: null, quote_quality: null }]);
        }
      } finally { await trial.end(); }
      await writeFile(process.argv[3], JSON.stringify(expected), { flag: 'wx' });
    } finally { await reference.query(`DROP DATABASE ${name}`); }
  } finally { await reference.end(); }
  console.log('Additive SQL matches Drizzle on fresh PostgreSQL and after replay');
} else if (mode === 'apply') {
  // A config accidentally attached to a trader service or preview must never migrate it.
  assert.equal(process.env.RAILWAY_PROJECT_ID, '411bdb77-88bf-4374-bf43-7fd2c9c42825');
  assert.equal(process.env.RAILWAY_ENVIRONMENT_ID, 'f3d7dcf8-f425-4341-8e1a-67a98962ed25');
  assert.equal(process.env.RAILWAY_SERVICE_ID, '5dfae435-eb41-440e-8741-9cccc750676f');
  await checkLaunchSettings(process.env);
  const expected = JSON.parse(await readFile(new URL('./roles-schema.json', import.meta.url), 'utf8'));
  const client = await connect(db.href);
  try { await apply(client, expected); } finally { await client.end(); }
  console.log('Roles, positions, call intake, outcome and Scanny access schema verified');
} else throw new Error('Expected verify or apply');
