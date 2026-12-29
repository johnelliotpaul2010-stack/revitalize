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
  const ws = new Workspace(mkdtempSync(join(tmpdir(), "omega-web-")));
  const w = await startWeb(ws, new LLM({ apiKey: "x", baseUrl: "http://127.0.0.1:9", models: ["m"] }), port);
  const t = new URL(w.url).searchParams.get("t")!;
  try {
    assert.equal((await hit(port, "/")).status, 401, "no code");
    assert.equal((await hit(port, "/?t=wrong" + t.slice(5))).status, 401, "wrong code");
    assert.equal((await hit(port, "/?t=" + t, { host: "evil.example:" + port })).status, 403, "DNS rebinding");
    // The code in the address is swapped for a sign-in cookie, then the page loads with it.
    const signin = await hit(port, "/?t=" + t);
    assert.equal(signin.status, 302);
    const page = await hit(port, "/", { headers: { cookie: "omega_session=" + t } });
    assert.equal(page.status, 200);
    assert.match(page.body, /<title>Omega<\/title>/);
    assert.equal((await hit(port, "/", { headers: { cookie: "omega_session=bad" } })).status, 401, "wrong cookie");
    assert.equal((await hit(port, "/api/state")).status, 401, "API without code");
    const st = await hit(port, "/api/state", { headers: { "x-omega-token": t } });
    assert.equal(st.status, 200, st.body);
    assert.equal(JSON.parse(st.body).root, ws.root);
    // A form post from another site can't send JSON with our header; plain posts are refused.
    assert.equal((await hit(port, "/api/chat?t=" + t, { method: "POST", headers: { "content-type": "text/plain" }, body: '{"text":"hi"}' })).status, 415);
    assert.equal((await hit(port, "/api/chat", { method: "POST", headers: { "x-omega-token": t, "content-type": "application/json" }, body: '{"text":""}' })).status, 400);
  } finally {
    await w.close();
  }
});

test("changes: list, diff and undo a file; undo a finished task with a reversing commit", async () => {
  const { changedFiles, fileDiff, undoFile, recentCommits, undoCommit, commitDiff } = await import("../src/changes.ts");
  const { mkdtempSync, writeFileSync, readFileSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execSync } = await import("node:child_process");
  const root = mkdtempSync(join(tmpdir(), "omega-chg-"));
  const sh = (c: string) => execSync(c, { cwd: root, stdio: "pipe" }).toString();
  sh("git init -q && git config user.email t@t && git config user.name t");
  writeFileSync(join(root, "a.txt"), "one\n");
  sh("git add -A && git commit -qm first");
  writeFileSync(join(root, "a.txt"), "two\n");
  writeFileSync(join(root, "new file.txt"), "hi\n");
  const files = await changedFiles(root);
  assert.deepEqual(files?.map((f) => f.path).sort(), ["a.txt", "new file.txt"]);
  assert.match(await fileDiff(root, "a.txt"), /-one\n\+two/);
  assert.equal(await fileDiff(root, "../etc/passwd"), "That file has no unsaved changes.");
  await undoFile(root, "a.txt");
  await undoFile(root, "new file.txt");
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
  assert.ok(!existsSync(join(root, "new file.txt")));
  writeFileSync(join(root, "a.txt"), "three\n");
  sh("git commit -qam 'Task: change a'");
  const [task] = await recentCommits(root);
  assert.equal(task.subject, "Task: change a");
  assert.match(await commitDiff(root, task.sha), /\+three/);
  assert.equal(await commitDiff(root, "HEAD; rm -rf /"), "Unknown change.");
  assert.match(await undoCommit(root, task.sha), /^Undid/);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
});
