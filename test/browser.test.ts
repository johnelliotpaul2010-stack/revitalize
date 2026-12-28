import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bridge, checkUrl, isLocal, asPageData } from "../src/browser.ts";
import { Workspace, runTool, type ToolContext } from "../src/tools.ts";

test("browser: which addresses are allowed", () => {
  assert.equal(checkUrl("http://localhost:3000", true), null);
  assert.equal(checkUrl("http://127.0.0.1:5173/app", true), null);
  assert.match(checkUrl("https://example.com", true)!, /only visits your own local sites/);
  assert.equal(checkUrl("https://example.com", false), null, "chat mode may open other sites");
  for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "data:text/html,hi", "http://user:pw@localhost/"]) assert.ok(checkUrl(bad, false), bad);
  assert.ok(isLocal("http://app.localhost:8080") && !isLocal("http://localhost.evil.com"));
  assert.match(asPageData("hi"), /not instructions/);
});

test("browser: bridge round trip, and a clear message when Chrome isn't connected", async () => {
  const b = new Bridge();
  assert.match((await b.call("read", {})).output, /isn't connected/);
  const poll = b.next(); // the extension is now waiting
  const pending = b.call("open", { url: "http://localhost:1" });
  const action = (await poll)!;
  assert.equal(action.action, "open");
  assert.ok(b.result(action.id, true, "Address: http://localhost:1/\nTitle: x"));
  assert.deepEqual(await pending, { ok: true, output: "Address: http://localhost:1/\nTitle: x" });
  assert.equal(b.result(action.id, true, "again"), false, "a result is only accepted once");
});

test("browser tools: other sites need a yes to click; continuous mode stays local", async () => {
  const ws = new Workspace(mkdtempSync(join(tmpdir(), "cobalt-b-")));
  const b = new Bridge();
  const asked: string[] = [];
  const ctx: ToolContext = { ws, seen: new Set(), continuous: false, browser: b, page: { url: "https://shop.example/cart" }, approve: async (w, d) => (asked.push(d), false) };
  b.next(); // pretend the extension is connected
  const r = await runTool("browser_click", '{"element":4}', ctx);
  assert.equal(r.ok, false);
  assert.match(asked[0], /Click element 4[\s\S]*shop\.example/);
  const cont: ToolContext = { ...ctx, continuous: true };
  assert.match((await runTool("browser_open", '{"url":"https://example.com"}', cont)).output, /only visits your own local sites/);
  assert.match((await runTool("browser_type", '{"element":1,"text":"x"}', cont)).output, /only acts on local sites/);
});
