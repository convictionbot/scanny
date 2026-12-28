import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("only team positions render the wallet override queue and decisions", async t => {
  const vite = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  t.after(() => vite.close());
  const { default: Positions } = await vite.ssrLoadModule("/src/MyPositions.tsx");
  const client = new QueryClient();
  t.after(() => client.clear());
  const previous = "A".repeat(44), replacement = "B".repeat(44);
  client.setQueryData(["self-positions", "session"], { walletAddress: previous, positions: [] });
  client.setQueryData(["wallet-change-review", "session"], [{
    id: 1, subject: "123", provider: "discord", previous, replacement, requestedAt: new Date().toISOString(),
  }]);
  const render = isTeam => renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(Positions, { account: "session", isTeam, hasDiscordSession: true })));
  const user = render(false);
  assert.match(user, /Submit request/);
  assert.doesNotMatch(user, /Approve change|Reject|Wallet changes · Admin only|Change wallet/);
  assert.ok(!user.includes(replacement));
  const admin = render(true);
  assert.match(admin, /Approve change/);
  assert.match(admin, /Reject/);
  assert.ok(admin.includes(replacement));
});
