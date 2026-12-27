import assert from 'node:assert/strict';
import { get as httpGet } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const [origin, sha] = process.argv.slice(2);
assert.match(sha ?? '', /^[a-f0-9]{40}$/);
const local = /^http:\/\/127\.0\.0\.1:\d+$/.test(origin);
assert.ok(local || origin === 'https://scanny.cash', 'Unknown smoke target');
const get = (path, base = origin, headers = {}) => fetch(new URL(path, base), {
  redirect: 'manual', signal: AbortSignal.timeout(8000), headers,
});
// A 200 from the previous container is not a successful deployment.
let ready = false;
for (let i = 0; i < (local ? 15 : 36); i++) {
  try {
    const r = await get(`/release.txt?rev=${sha}&check=${i}`);
    if (r.status === 200 && (await r.text()).trim() === sha) { ready = true; break; }
  } catch { /* expected during start/cutover */ }
  await delay(local ? 1000 : 5000);
}
assert.ok(ready, 'Expected release revision never became live');
const health = await get('/api/healthz');
assert.equal(health.status, 200); assert.equal((await health.json()).status, 'ok');
for (const path of ['/api/overview', '/api/user/positions']) assert.equal((await get(path)).status, 401, path);
for (const path of ['/', '/login']) {
  const shell = await get(path);
  assert.equal(shell.status, 200); assert.match(shell.headers.get('content-type') ?? '', /text\/html/);
  const asset = (await shell.text()).match(/src="(\/assets\/[^"/]+-[\w-]+\.js)"/);
  assert.ok(asset, `Missing built dashboard entry on ${path}`);
  const js = await get(asset[1]); assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') ?? '', /javascript/);
}
// On loopback exercise the actual production host-selection path, including a proxy alias.
const login = local ? await new Promise((resolve, reject) => {
  const req = httpGet(new URL('/api/admin/auth/discord', origin), { signal: AbortSignal.timeout(8000), headers: {
    host: 'scanny.cash', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'scannybot.fun',
  } }, res => { res.resume(); resolve({status: res.statusCode, location: res.headers.location}); });
  req.on('error', reject);
}) : await get('/api/admin/auth/discord').then(r => ({status: r.status, location: r.headers.get('location')}));
assert.equal(login.status, 302, 'Discord sign-in must redirect');
const to = new URL(login.location ?? '/', origin);
assert.ok(to.origin === 'https://discord.com' && to.pathname === '/oauth2/authorize', 'Wrong OAuth destination');
assert.ok(to.searchParams.get('redirect_uri') === 'https://scanny.cash/api/admin/auth/discord/callback', 'Wrong Discord callback host');
assert.ok(to.searchParams.get('scope')?.split(' ').includes('guilds'), 'Public login must support community owners');
for (const host of ['scannycards.fun', 'www.scannycards.fun']) {
  console.log('Checking card-host isolation for ' + host);
  const card = await get('/', local ? origin : `https://${host}`, local ? { 'x-forwarded-host': host } : {});
  assert.equal(card.status, 404, `${host} must not serve the dashboard`);
}
console.log(`Verified ${sha}: revision, health, built assets, guest access, OAuth redirect and card isolation`);
