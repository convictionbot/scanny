import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("both public invite pairs install the intended bots and explain missing menus", async (t) => {
  const vite = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  t.after(() => vite.close());
  const { default: LandingPage } = await vite.ssrLoadModule("/src/LandingPage.tsx");
  const home = renderToStaticMarkup(createElement(QueryClientProvider,
    { client: new QueryClient() }, createElement(LandingPage)));
  const { default: LoginPage } = await vite.ssrLoadModule("/src/LoginPage.tsx");
  const login = renderToStaticMarkup(createElement(LoginPage, {
    onWalletSignIn() {}, onBackToSite() {}, busy: false, isLoading: false,
    sessionError: false, error: null,
  }));
  assert.match(home, />Dashboard<\/a>/);
  assert.doesNotMatch(home, /Dashboard · Soon/);
  assert.match(login, /href="https:\/\/t\.me\/Scannydotbot\?start=help"/);
  assert.match(login, /Telegram commands/);
  assert.match(login, /Positions → Link Telegram/);
  assert.match(login, /Communities → Connect Telegram/);
  assert.match(login, /href="\/api\/admin\/auth\/discord"/);
  assert.match(login, /Continue with Telegram/);
  assert.doesNotMatch(login, /scanny-shades-phone\.webp/);
  const docs = await readFile(new URL("../public/docs.html", import.meta.url), "utf8");
  for (const page of [home, docs]) {
    assert.match(page, /@Scanny help/);
    assert.match(page, /\/help@Scannydotbot/);
  }

  const links = [...home.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>/g)]
    .map(([, href]) => new URL(href.replaceAll("&amp;", "&"), "https://scanny.cash"));
  const discord = links.filter((link) => link.origin === "https://discord.com");
  assert.equal(discord.length, 2);
  for (const link of discord) {
    assert.equal(link.pathname, "/oauth2/authorize");
    assert.deepEqual(Object.fromEntries(link.searchParams), {
      client_id: "1585112363684864002",
      integration_type: "0",
      scope: "bot applications.commands",
      permissions: "117760",
    });
  }
  const telegram = links.filter((link) => link.origin === "https://t.me");
  assert.equal(telegram.length, 2);
  for (const link of telegram) {
    assert.equal(link.href, "https://t.me/Scannydotbot?startgroup=true");
  }
});
