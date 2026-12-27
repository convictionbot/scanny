// Provider metadata is read-only. Never send the bot token to a redirect or log response contents.
import assert from 'node:assert/strict';
const origin = 'https://scanny.cash';
export async function checkLaunchSettings(env, fetcher = fetch) {
  assert.ok((env.SESSION_SECRET || '').length >= 32, 'SESSION_SECRET must be configured');
  for (const key of ['DISCORD_CLIENT_ID','DISCORD_CLIENT_SECRET','DISCORD_BOT_TOKEN','TELEGRAM_BOT_TOKEN']) {
    assert.ok(env[key]?.trim(), `Missing ${key}`);
  }
  const allowed = (env.ADMIN_ALLOWED_ORIGINS || '').split(',');
  assert.ok(allowed.some(entry => entry.trim() === origin), 'Missing dashboard allowed origin');
  const response = await fetcher('https://discord.com/api/v10/applications/@me', {
    headers: {Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`}, redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  assert.ok(response.ok, `Cannot confirm Discord application metadata: HTTP ${response.status}`);
  const app = await response.json();
  assert.ok(app.id === env.DISCORD_CLIENT_ID, 'Discord application and bot do not match');
  const callback = `${origin}/api/admin/auth/discord/callback`;
  assert.ok(Array.isArray(app.redirect_uris) && app.redirect_uris.some(uri => uri === callback), 'Register the scanny.cash callback on the Discord application before deploying');
}
