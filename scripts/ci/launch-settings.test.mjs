import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLaunchSettings } from '../../lib/db/scripts/check-launch-settings.mjs';
const env = { SESSION_SECRET: 'not-live'.repeat(5), DISCORD_CLIENT_ID: 'app', DISCORD_CLIENT_SECRET: 'fixture', DISCORD_BOT_TOKEN: 'fixture', TELEGRAM_BOT_TOKEN: 'fixture', ADMIN_ALLOWED_ORIGINS: 'https://scanny.cash' };
const callback = 'https://scanny.cash/api/admin/auth/discord/callback';
test('checks the exact registered callback and app, without following redirects', async () => {
  await checkLaunchSettings(env, async (url, options) => {
    assert.equal(url, 'https://discord.com/api/v10/applications/@me'); assert.equal(options.redirect, 'error');
    return Response.json({ id: 'app', redirect_uris: [callback] });
  });
});
test('requires only the canonical callback even with stale legacy settings', async () => {
  const legacy = 'https://scannybot.fun';
  const scoped = {...env, ADMIN_ALLOWED_ORIGINS:`${legacy}, https://scanny.cash `, ADMIN_DISCORD_TEAM_ORIGIN:legacy};
  const metadata = uris => async () => Response.json({id:'app',redirect_uris:uris});
  await checkLaunchSettings(scoped, metadata([callback]));
  await assert.rejects(checkLaunchSettings(scoped, metadata([`${legacy}/api/admin/auth/discord/callback`])), /scanny.cash callback/);
});
test('requires an exact dashboard origin and registered callback array entry', async () => {
  const metadata = async () => Response.json({id:'app',redirect_uris:[callback]});
  for (const value of ['https://scanny.cash.example.org', 'https://example.org/https://scanny.cash', 'https://scanny.cash/app']) {
    await assert.rejects(checkLaunchSettings({...env, ADMIN_ALLOWED_ORIGINS:value}, metadata), /Missing dashboard allowed origin/);
  }
  for (const uris of [callback, [callback + '/extra']]) {
    await assert.rejects(checkLaunchSettings(env, async () => Response.json({id:'app',redirect_uris:uris})), /scanny.cash callback/);
  }
});
test('rejects wrong Discord app, absent callback and provider failure', async () => {
  for (const data of [{ id: 'other', redirect_uris: [callback] }, { id: 'app', redirect_uris: [] }]) {
    await assert.rejects(checkLaunchSettings(env, async () => Response.json(data)));
  }
  await assert.rejects(checkLaunchSettings(env, async () => new Response(null, {status: 503})), /503/);
});
