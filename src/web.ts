// Website version: the same engine behind a local page at http://localhost:<port>.
// Only this computer can reach it (bound to 127.0.0.1), and every request needs a secret token from the
// address Cobalt prints, so other websites open in your browser can't drive it.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { newSession, runTurn, type AgentEvents, type Session } from "./agent.ts";
import type { LLM } from "./llm.ts";
import { parseTasks, runLoop } from "./loop.ts";
import type { ToolResult, Workspace } from "./tools.ts";
import { Bridge } from "./browser.ts";
import { changedFiles, commitDiff, fileDiff, recentCommits, undoCommit, undoFile } from "./changes.ts";

type Client = ServerResponse;
const PAGE = join(dirname(fileURLToPath(import.meta.url)), "web", "page.html");

export async function startWeb(ws: Workspace, llm: LLM, port: number, opts: { yes?: boolean; open?: (url: string) => void } = {}) {
  const token = randomBytes(18).toString("base64url");
  const clients = new Set<Client>();
  const history: string[] = []; // replayed to a page that connects late or reloads
  const send = (type: string, data: unknown) => {
    const line = `data: ${JSON.stringify({ type, data, at: Date.now() })}\n\n`;
    history.push(line);
    if (history.length > 2000) history.splice(0, history.length - 2000);
    for (const c of clients) c.write(line);
  };

  // Approvals: the page gets a question and answers it; continuous runs never ask.
  const waiting = new Map<string, (yes: boolean) => void>();
  const approve = (what: string, detail: string) =>
    new Promise<boolean>((resolve) => {
      if (opts.yes) return resolve(true);
      const id = randomBytes(6).toString("hex");
      waiting.set(id, resolve);
      send("approve", { id, what, detail });
    });

  // Questions before a goal starts: shown as a card with a text box.
  const answers = new Map<string, (text: string) => void>();
  const ask = (question: string) =>
    new Promise<string>((resolve) => {
      const id = randomBytes(6).toString("hex");
      answers.set(id, resolve);
      send("question", { id, question });
    });

  const bridge = new Bridge();
  let session: Session = newSession(ws, llm, approve, false, bridge);
  let busy: null | "chat" | "loop" = null;
  let ctrl = new AbortController();

  const events: AgentEvents & { status: (m: string) => void } = {
    text: (t) => send("text", t),
    toolStart: (name, args) => send("tool_start", { name, args: safeArgs(args) }),
    toolEnd: (name, r: ToolResult) => send("tool_end", { name, ok: r.ok, summary: r.summary, output: r.output.slice(0, 4000) }),
    notice: (m) => send("notice", m),
    status: (m) => send("status", m),
  };

  async function state() {
    const tasksFile = join(ws.root, ".cobalt", "tasks.md");
    const tasks = existsSync(tasksFile) ? parseTasks(readFileSync(tasksFile, "utf8")) : { goal: "", tasks: [] };
    const [changes, commits] = await Promise.all([changedFiles(ws.root), recentCommits(ws.root)]);
    return { root: ws.root, model: llm.model, busy, browser: bridge.connected, tasks, changes, commits };
  }

  const server = createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    // DNS-rebinding guard: only answer to our own address.
    const host = (req.headers.host ?? "").toLowerCase();
    if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) return json(res, 403, { error: "Wrong host." });
    const given = url.searchParams.get("t") ?? (req.headers["x-cobalt-token"] as string | undefined) ?? "";
    const authed = given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token));

    if (url.pathname === "/" && req.method === "GET") {
      if (!authed) return html(res, 401, "<p style='font-family:system-ui;padding:40px'>Open Cobalt with the full address it printed in the terminal (it includes a secret code).</p>");
      return html(res, 200, readFileSync(PAGE, "utf8"));
    }
    if (!authed) return json(res, 401, { error: "Missing or wrong token." });
    // Writes must come from our own page (blocks cross-site form posts).
    if (req.method === "POST" && req.headers["content-type"] !== "application/json") return json(res, 415, { error: "JSON only." });

    if (url.pathname === "/api/events" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": connected\n\n"); // sends the headers now, so the page knows it's connected
      for (const line of history) res.write(line);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      req.on("close", () => (clearInterval(ping), clients.delete(res)));
      return;
    }
    if (url.pathname === "/api/state" && req.method === "GET") return json(res, 200, await state());
    if (url.pathname === "/api/diff" && req.method === "GET") {
      const file = url.searchParams.get("file"), commit = url.searchParams.get("commit");
      return json(res, 200, { diff: file ? await fileDiff(ws.root, file) : commit ? await commitDiff(ws.root, commit) : "" });
    }
    // Chrome extension: long-poll for the next browser action, then post its result.
    if (url.pathname === "/api/browser/next" && req.method === "GET") {
      const wasConnected = bridge.connected;
      const pending = bridge.next();
      if (!wasConnected) send("browser", true);
      return json(res, 200, { action: await pending });
    }

    if (req.method !== "POST") return json(res, 404, { error: "Not found." });
    const body = await readJson(req, url.pathname === "/api/browser/result" || url.pathname === "/api/upload" ? 12_000_000 : 1_000_000);

    if (url.pathname === "/api/chat") {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return json(res, 400, { error: "Say what you want built." });
      if (busy) return json(res, 409, { error: "Cobalt is still working. Stop it first, or wait." });
      busy = "chat";
      ctrl = new AbortController();
      send("user", text);
      send("busy", busy);
      json(res, 202, { ok: true });
      const r = await runTurn(session, text, events, { signal: ctrl.signal });
      send("result", r);
      busy = null;
      send("busy", null);
      return;
    }
    if (url.pathname === "/api/loop") {
      if (busy) return json(res, 409, { error: "Cobalt is still working. Stop it first, or wait." });
      const goal = typeof body.goal === "string" ? body.goal.trim() : "";
      const maxTasks = Number(body.maxTasks) || undefined, hours = Number(body.hours) || undefined;
      busy = "loop";
      ctrl = new AbortController();
      send("user", goal ? `Continuous: ${goal}` : "Continue the last goal");
      send("busy", busy);
      json(res, 202, { ok: true });
      try {
        const r = await runLoop(ws, llm, { goal: goal || undefined, maxTasks, hours, signal: ctrl.signal, events, browser: bridge, ask });
        send("status", `Finished ${r.finished} task(s).`);
      } catch (e) {
        send("error", (e as Error).message);
      }
      busy = null;
      send("busy", null);
      return;
    }
    if (url.pathname === "/api/browser/result") {
      const done = bridge.result(String(body.id), body.ok === true, typeof body.output === "string" ? body.output : "");
      return json(res, done ? 200 : 404, { ok: done });
    }
    if (url.pathname === "/api/stop") {
      ctrl.abort();
      for (const [, resolve] of waiting) resolve(false);
      waiting.clear();
      for (const fn of answers.values()) fn("");
      answers.clear();
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/api/upload") {
      // A picture pasted or dropped into the chat: saved in .cobalt/uploads for look_at_image.
      const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data ?? ""));
      if (!m) return json(res, 400, { error: "Only PNG, JPEG, WebP or GIF images." });
      const dir = join(ws.root, ".cobalt", "uploads");
      mkdirSync(dir, { recursive: true });
      const name = `${Date.now()}-${String(body.name ?? "image").replace(/[^\w.-]/g, "_").replace(/\.\w+$/, "").slice(0, 40)}.${m[1] === "jpeg" ? "jpg" : m[1]}`;
      writeFileSync(join(dir, name), Buffer.from(m[2], "base64"));
      return json(res, 200, { path: `.cobalt/uploads/${name}` });
    }
    if (url.pathname === "/api/undo") {
      if (busy) return json(res, 409, { error: "Stop the current work first." });
      const msg = body.file ? await undoFile(ws.root, String(body.file)) : body.commit ? await undoCommit(ws.root, String(body.commit)) : "Nothing to undo.";
      send("notice", msg);
      return json(res, 200, { ok: true, message: msg });
    }
    if (url.pathname === "/api/answer") {
      const fn = answers.get(String(body.id));
      if (!fn) return json(res, 404, { error: "That question was already answered." });
      answers.delete(String(body.id));
      const text = String(body.text ?? "").slice(0, 2000);
      fn(text);
      send("answered", { id: body.id, text });
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/api/approve") {
      const fn = waiting.get(String(body.id));
      if (!fn) return json(res, 404, { error: "That question was already answered." });
      waiting.delete(String(body.id));
      fn(body.yes === true);
      send("approved", { id: body.id, yes: body.yes === true });
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/api/new") {
      if (busy) return json(res, 409, { error: "Stop the current work first." });
      session.procs.stopAll();
      session = newSession(ws, llm, approve, false, bridge);
      history.length = 0;
      send("cleared", null);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: "Not found." });
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  process.on("exit", () => session.procs.stopAll());
  const url = `http://localhost:${port}/?t=${token}`;
  opts.open?.(url);
  return { url, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function safeArgs(args: string) {
  try {
    const a = JSON.parse(args);
    if (typeof a.content === "string" && a.content.length > 400) a.content = a.content.slice(0, 400) + "…";
    return a;
  } catch {
    return {};
  }
}

function readJson(req: IncomingMessage, limit = 1_000_000): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (d) => {
      raw += d;
      if (raw.length > limit) req.destroy();
    });
    req.on("end", () => {
      try {
        const v = JSON.parse(raw || "{}");
        resolve(v && typeof v === "object" ? v : {});
      } catch {
        resolve({});
      }
    });
  });
}

function json(res: ServerResponse, status: number, body: unknown) {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function html(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    // Only Cobalt's own Chrome extension may show this page in a frame (its side panel).
    "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'self' chrome-extension:",
    "referrer-policy": "no-referrer",
  });
  res.end(body);
}
