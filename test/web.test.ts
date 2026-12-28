import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { startWeb } from "../src/web.ts";
import { Workspace } from "../src/tools.ts";
import { LLM } from "../src/llm.ts";

function hit(port: number, path: string, o: { method?: string; host?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: { host: o.host ?? `localhost:${port}`, ...o.headers } }, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on("error", reject);
    r.end(o.body);
  });
}

test("web: only our own page with the secret code can use it", async () => {
  const port = 4300 + Math.floor(Math.random() * 500);
  const ws = new Workspace(mkdtempSync(join(tmpdir(), "cobalt-web-")));
  const w = await startWeb(ws, new LLM({ apiKey: "x", baseUrl: "http://127.0.0.1:9", models: ["m"] }), port);
  const t = new URL(w.url).searchParams.get("t")!;
  try {
    assert.equal((await hit(port, "/")).status, 401, "no code");
    assert.equal((await hit(port, "/?t=wrong" + t.slice(5))).status, 401, "wrong code");
    assert.equal((await hit(port, "/?t=" + t, { host: "evil.example:" + port })).status, 403, "DNS rebinding");
    const page = await hit(port, "/?t=" + t);
    assert.equal(page.status, 200);
    assert.match(page.body, /<title>Cobalt<\/title>/);
    assert.equal((await hit(port, "/api/state")).status, 401, "API without code");
    const st = await hit(port, "/api/state", { headers: { "x-cobalt-token": t } });
    assert.equal(st.status, 200);
    assert.equal(JSON.parse(st.body).root, ws.root);
    // A form post from another site can't send JSON with our header; plain posts are refused.
    assert.equal((await hit(port, "/api/chat?t=" + t, { method: "POST", headers: { "content-type": "text/plain" }, body: '{"text":"hi"}' })).status, 415);
    assert.equal((await hit(port, "/api/chat", { method: "POST", headers: { "x-cobalt-token": t, "content-type": "application/json" }, body: '{"text":""}' })).status, 400);
  } finally {
    await w.close();
  }
});
