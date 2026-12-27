import { beforeAll, afterAll, expect, it } from "vitest";
import { server } from "../../../scanner-dashboard/serve.mjs";
import { requestWithHost as fetch } from "./requestWithHost";

let base;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});
it("never serves dashboard HTML or assets on the card domain", async () => {
  for (const path of ["/", "/admin", "/assets/index.js", "/index.html"]) {
    for (const headers of [
      { Host: "scannycards.fun" },
      { Host: "www.scannycards.fun" },
      { Host: "internal.proxy", "X-Forwarded-Host": "scannycards.fun" },
    ]) {
      const result = await fetch(base + path, { headers });
      expect(result.status).toBe(404);
      expect(await result.text()).toBe("Not found");
    }
  }
});

it("continues serving the built dashboard on the original domain", async () => {
  const result = await fetch(base + "/", { headers: { Host: "admin.example" } });
  expect(result.status).toBe(200);
  expect(result.headers.get("content-type")).toContain("text/html");
  expect(await result.text()).toContain('<div id="root">');
});

const documentTitles = {
  "/docs.html": "Scanny Docs",
  "/privacy.html": "Privacy Policy",
  "/eula.html": "End User License Agreement (EULA)",
  "/rules.html": "Rules Sheet",
};
it.each(Object.entries(documentTitles))("serves %s without a session, but never on a card host", async (path, title) => {
  const response = await fetch(base + path, { headers: { Host: "scanny.cash" } });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/html");
  const html = await response.text();
  expect(html).toContain(`<h1>${title}</h1>`);
  expect(html).not.toContain('<div id="root">');
  for (const doc of Object.keys(documentTitles)) expect(html).toContain(`href="${doc}"`);
  for (const host of ["scannycards.fun", "www.scannycards.fun"]) {
    expect((await fetch(base + path, { headers: { Host: host } })).status).toBe(404);
  }
});
