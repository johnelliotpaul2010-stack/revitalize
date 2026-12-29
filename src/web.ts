// The Omega website: the whole app in your browser at http://localhost:<port>.
// - Only this computer can reach it (bound to 127.0.0.1, Host header checked against DNS rebinding).
// - Signing in: the address Omega prints carries a secret; the first visit swaps it for a cookie
//   (HttpOnly, SameSite=Strict), so the installed app and bookmarks work without the long address.
// - The app being built is previewed on a second port, so its scripts can't reach Omega's controls.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { newSession, runTurn, type AgentEvents, type Session } from "./agent.ts";
import type { LLM } from "./llm.ts";
import { parseTasks, runLoop } from "./loop.ts";
import { Workspace, type ToolResult } from "./tools.ts";
import { Bridge } from "./browser.ts";
import { changedFiles, commitDiff, fileDiff, recentCommits, undoCommit, undoFile } from "./changes.ts";
import { startPreview } from "./preview.ts";
import {
  allowedFolder, createProject, listAutomations, listChats, listProjects, loadChat, newChat, nextRun, PROJECTS_DIR,
  rememberFolder, saveAutomations, saveChat, webToken, type Automation, type Chat,
} from "./store.ts";
import { activeProviders, PROVIDERS } from "./providers.ts";
import { formatFindings, review } from "./review.ts";
import { benchmark, pickTeam, saveTeam } from "./models.ts";
import { loadConfig } from "./config.ts";

const ASSETS = join(dirname(fileURLToPath(import.meta.url)), "web");
const COOKIE = "omega_session";

export async function startWeb(startWs: Workspace, llm: LLM, port: number, opts: { yes?: boolean; open?: (url: string) => void } = {}) {
  const token = webToken();
  let ws = startWs;
  rememberFolder(ws.root);
  const clients = new Set<ServerResponse>();
  let chat: Chat = newChat();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const persist = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      chat.messages = session.messages;
      chat.updated = Date.now();
      saveChat(ws.root, chat);
    }, 1500);
  };

  // Events go to every open page; chat events are also saved with the chat.
  const broadcast = (type: string, data: unknown) => {
    const line = `data: ${JSON.stringify({ type, data, at: Date.now() })}\n\n`;
    for (const c of clients) c.write(line);
  };
  const send = (type: string, data: unknown) => {
    chat.events.push({ type, data, at: Date.now() });
    broadcast(type, data);
    persist();
  };

  const waiting = new Map<string, (yes: boolean) => void>();
  const approve = (what: string, detail: string) =>
    new Promise<boolean>((resolve) => {
      if (opts.yes) return resolve(true);
      const id = randomBytes(6).toString("hex");
      waiting.set(id, resolve);
      send("approve", { id, what, detail });
    });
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
  let previewUrl = "";

  const previewPort = port + 1;
  const preview = await startPreview(previewPort, () => ws.root);

  const events: AgentEvents & { status: (m: string) => void } = {
    text: (t) => send("text", t),
    delta: (t) => broadcast("delta", t), // live words aren't saved; the whole reply is
    toolStart: (name, args) => send("tool_start", { name, args: safeArgs(args) }),
    toolEnd: (name, r: ToolResult) => {
      send("tool_end", { name, ok: r.ok, summary: r.summary, output: r.output.slice(0, 4000) });
      // A dev server came up: show it in the preview. A file changed: refresh the preview.
      const m = name === "start_process" ? /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})[^\s'")]*/.exec(r.output) : null;
      if (m && Number(m[1]) !== port) {
        previewUrl = `http://localhost:${m[1]}/`;
        broadcast("preview", previewUrl);
      } else if (/^(write_file|edit_file|delete_file)$/.test(name) && r.ok) broadcast("files_changed", null);
    },
    notice: (m) => send("notice", m),
    status: (m) => send("status", m),
  };

  function switchChat(next: Chat) {
    if (saveTimer) (clearTimeout(saveTimer), (saveTimer = null));
    chat.messages = session.messages;
    saveChat(ws.root, chat);
    session.procs.stopAll();
    session = newSession(ws, llm, approve, false, bridge);
    if (next.messages.length > 1) session.messages.push(...next.messages.slice(1)); // fresh instructions, restored talk
    chat = next;
    previewUrl = "";
    broadcast("reload", null);
  }

  function switchProject(root: string) {
    switchChat(newChat());
    ws = new Workspace(root);
    rememberFolder(ws.root);
    session = newSession(ws, llm, approve, false, bridge);
    const last = listChats(ws.root)[0];
    const restored = last ? loadChat(ws.root, last.id) : null;
    if (restored) switchChat(restored);
    else broadcast("reload", null);
  }

  async function state() {
    const tasksFile = join(ws.root, ".omega", "tasks.md");
    const tasks = existsSync(tasksFile) ? parseTasks(readFileSync(tasksFile, "utf8")) : { goal: "", tasks: [] };
    const [changes, commits] = await Promise.all([changedFiles(ws.root), recentCommits(ws.root)]);
    const active = new Set(activeProviders().map((a) => a.id));
    return {
      root: ws.root, project: ws.root.split("/").pop(), model: llm.model, busy, browser: bridge.connected, tasks, changes, commits,
      chat: { id: chat.id, title: chat.title }, preview: previewUrl || preview.url, staticPreview: preview.url,
      services: PROVIDERS.map((p) => ({ id: p.id, name: p.name, active: active.has(p.id) })),
    };
  }

  // ---------- automations: goals that run on a schedule, one at a time, in their own project ----------
  let autoRunning: string | null = null;
  const autoCtrl = new AbortController();
  async function runAutomation(a: Automation) {
    autoRunning = a.id;
    broadcast("automations", null);
    let result = "";
    try {
      if (!existsSync(a.project) || !allowedFolder(a.project)) throw new Error("project folder is gone");
      const aws = new Workspace(a.project);
      const r = await runLoop(aws, llm, { goal: a.goal, maxTasks: a.maxTasks, signal: autoCtrl.signal, events: { status: (m) => broadcast("auto_status", { id: a.id, text: m }) } });
      result = `Finished ${r.finished} task(s)`;
    } catch (e) {
      result = `Problem: ${(e as Error).message.slice(0, 200)}`;
    }
    const list = listAutomations();
    const item = list.find((x) => x.id === a.id);
    if (item) Object.assign(item, { lastRun: Date.now(), lastResult: result });
    saveAutomations(list);
    autoRunning = null;
    broadcast("automations", null);
  }
  const scheduler = setInterval(() => {
    if (autoRunning) return;
    const due = listAutomations().find((a) => !a.paused && nextRun(a) <= Date.now());
    if (due) void runAutomation(due);
  }, 30_000);
  scheduler.unref();

  const server = createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  });

  function authed(req: IncomingMessage, url: URL) {
    const fromCookie = /(?:^|;\s*)omega_session=([\w-]+)/.exec(req.headers.cookie ?? "")?.[1];
    const given = url.searchParams.get("t") ?? (req.headers["x-omega-token"] as string | undefined) ?? fromCookie ?? "";
    return given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token));
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const host = (req.headers.host ?? "").toLowerCase();
    if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) return json(res, 403, { error: "Wrong host." });

    // Installable-app files hold nothing private.
    if (req.method === "GET" && url.pathname === "/manifest.webmanifest") return file(res, "manifest.webmanifest", "application/manifest+json");
    if (req.method === "GET" && url.pathname === "/sw.js") return file(res, "sw.js", "text/javascript");
    if (req.method === "GET" && /^\/icon(-\d+)?\.(png|svg)$/.test(url.pathname)) return file(res, url.pathname.slice(1), url.pathname.endsWith(".svg") ? "image/svg+xml" : "image/png");
    if (url.pathname === "/api/ping") return json(res, 200, { omega: true });

    const ok = authed(req, url);
    if (url.pathname === "/" && req.method === "GET") {
      if (!ok) return html(res, 401, `<body style="font:15px system-ui;padding:48px;max-width:560px;margin:auto;line-height:1.6"><h2>Omega</h2><p>Open Omega from the terminal once with <code>omega</code>. It opens this page signed in, and after that this browser (and the installed app) stays signed in.</p></body>`);
      if (url.searchParams.has("t")) {
        // Swap the secret in the address for a cookie, then drop it from the address bar.
        res.writeHead(302, { "set-cookie": `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`, location: "/" + (url.searchParams.get("embed") ? "?embed=1" : "") });
        return res.end();
      }
      return html(res, 200, readFileSync(join(ASSETS, "page.html"), "utf8"));
    }
    if (!ok) return json(res, 401, { error: "Not signed in. Open Omega from the terminal with: omega" });
    if (req.method === "POST" && req.headers["content-type"] !== "application/json") return json(res, 415, { error: "JSON only." });

    if (url.pathname === "/api/events" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": connected\n\n");
      for (const e of chat.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "replayed", data: null, at: Date.now() })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      req.on("close", () => (clearInterval(ping), clients.delete(res)));
      return;
    }
    if (req.method === "GET") {
      if (url.pathname === "/api/state") return json(res, 200, await state());
      if (url.pathname === "/api/projects") return json(res, 200, { projects: listProjects(ws.root), base: PROJECTS_DIR });
      if (url.pathname === "/api/chats") return json(res, 200, { chats: listChats(ws.root), current: chat.id });
      if (url.pathname === "/api/automations") return json(res, 200, { automations: listAutomations().map((a) => ({ ...a, next: a.paused ? null : nextRun(a), running: a.id === autoRunning })) });
      if (url.pathname === "/api/diff") {
        const f = url.searchParams.get("file"), c = url.searchParams.get("commit");
        return json(res, 200, { diff: f ? await fileDiff(ws.root, f) : c ? await commitDiff(ws.root, c) : "" });
      }
      if (url.pathname === "/api/browser/next") {
        const was = bridge.connected;
        const pending = bridge.next();
        if (!was) broadcast("browser", true);
        return json(res, 200, { action: await pending });
      }
      return json(res, 404, { error: "Not found." });
    }

    if (req.method !== "POST") return json(res, 404, { error: "Not found." });
    const body = await readJson(req, url.pathname === "/api/browser/result" || url.pathname === "/api/upload" ? 12_000_000 : 1_000_000);
    const idle = () => (busy ? (json(res, 409, { error: "Omega is still working. Stop it first, or wait." }), false) : true);
    const title = (t: string) => {
      if (chat.title === "New chat") chat.title = t.replace(/\[image: [^\]]+\]/g, "").trim().slice(0, 60) || "Chat";
    };

    switch (url.pathname) {
      case "/api/chat": {
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) return json(res, 400, { error: "Say what you want built." });
        if (!idle()) return;
        busy = "chat";
        ctrl = new AbortController();
        title(text);
        send("user", text);
        broadcast("busy", busy);
        json(res, 202, { ok: true });
        const r = await runTurn(session, text, events, { signal: ctrl.signal });
        send("result", r);
        busy = null;
        broadcast("busy", null);
        return;
      }
      case "/api/loop": {
        if (!idle()) return;
        const goal = typeof body.goal === "string" ? body.goal.trim() : "";
        busy = "loop";
        ctrl = new AbortController();
        title(goal || "Continue building");
        send("user", goal ? `Build: ${goal}` : "Continue the last goal");
        broadcast("busy", busy);
        json(res, 202, { ok: true });
        try {
          const r = await runLoop(ws, llm, { goal: goal || undefined, maxTasks: Number(body.maxTasks) || undefined, hours: Number(body.hours) || undefined, signal: ctrl.signal, events, browser: bridge, ask });
          send("result", { status: r.finished ? "done" : "gave_up", summary: `Finished ${r.finished} task(s). The Tasks tab shows each one.` });
        } catch (e) {
          send("error", (e as Error).message);
        }
        busy = null;
        broadcast("busy", null);
        return;
      }
      case "/api/review": {
        if (!idle()) return;
        busy = "chat";
        ctrl = new AbortController();
        const target = typeof body.target === "string" && body.target.trim() ? body.target.trim() : undefined;
        title(`Review ${target ?? "changes"}`);
        send("user", `/review${target ? " " + target : ""}`);
        broadcast("busy", busy);
        json(res, 202, { ok: true });
        try {
          const r = await review(ws, llm, { target, signal: ctrl.signal, events });
          send("result", r.empty ? { status: "done", summary: `Nothing to review in ${r.title}.` } : { status: r.findings.length ? "gave_up" : "done", summary: `**Review of ${r.title.split("\n")[0]}**\n\n${formatFindings(r.findings)}${r.dropped ? `\n\n(${r.dropped} doubtful finding(s) dropped.)` : ""}` });
        } catch (e) {
          send("error", (e as Error).message);
        }
        busy = null;
        broadcast("busy", null);
        return;
      }
      case "/api/models": {
        if (!idle()) return;
        busy = "chat";
        title("Model test");
        send("user", "/models");
        broadcast("busy", busy);
        json(res, 202, { ok: true });
        send("status", "Testing every free model you have a key for, all at once, on 3 coding tasks (a few minutes)…");
        try {
          const results = await benchmark(loadConfig(), { onResult: (r) => send("status", `${r.accuracy >= 0.66 ? "✓" : "✗"} ${r.model} · ${Math.round(r.accuracy * 100)}%${r.seconds ? ` · ${r.seconds.toFixed(1)}s` : ""}${r.note ? ` · ${r.note}` : ""}`) });
          saveTeam(results);
          const team = pickTeam(results);
          send("result", { status: "done", summary: `**Team: ${team.length} model(s)**, best first:\n${team.map((m) => "- " + m).join("\n") || "- none passed; keeping the built-in list"}\n\nRestart Omega to use the new team.` });
        } catch (e) {
          send("error", (e as Error).message);
        }
        busy = null;
        broadcast("busy", null);
        return;
      }
      case "/api/stop":
        ctrl.abort();
        for (const [, r] of waiting) r(false);
        waiting.clear();
        for (const fn of answers.values()) fn("");
        answers.clear();
        return json(res, 200, { ok: true });
      case "/api/new":
        if (!idle()) return;
        switchChat(newChat());
        return json(res, 200, { ok: true });
      case "/api/chats/open": {
        if (!idle()) return;
        const c = loadChat(ws.root, String(body.id ?? ""));
        if (!c) return json(res, 404, { error: "That chat is gone." });
        switchChat(c);
        return json(res, 200, { ok: true });
      }
      case "/api/projects/create": {
        if (!idle()) return;
        const dir = createProject(String(body.name ?? ""));
        await new Promise((r) => execFile("git", ["init", "-q"], { cwd: dir }, r));
        switchProject(dir);
        return json(res, 200, { ok: true, path: dir });
      }
      case "/api/projects/open": {
        if (!idle()) return;
        const path = String(body.path ?? "");
        if (!allowedFolder(path)) return json(res, 403, { error: "Omega only opens folders in Omega Projects or ones you started it in." });
        switchProject(path);
        return json(res, 200, { ok: true });
      }
      case "/api/automations/save": {
        const goal = String(body.goal ?? "").trim().slice(0, 2000);
        const every = (["hour", "day", "week"] as const).find((e) => e === body.every) ?? "day";
        if (!goal) return json(res, 400, { error: "Say what it should do." });
        const list = listAutomations();
        const at = /^\d{1,2}:\d{2}$/.test(String(body.at)) ? String(body.at) : "09:00";
        if (body.id) {
          const a = list.find((x) => x.id === body.id);
          if (!a) return json(res, 404, { error: "Not found." });
          Object.assign(a, { goal, every, at, paused: body.paused === true, maxTasks: Math.min(10, Number(body.maxTasks) || a.maxTasks) });
        } else list.push({ id: randomBytes(4).toString("hex"), project: ws.root, goal, every, at, maxTasks: Math.min(10, Number(body.maxTasks) || 3) });
        saveAutomations(list);
        broadcast("automations", null);
        return json(res, 200, { ok: true });
      }
      case "/api/automations/delete":
        saveAutomations(listAutomations().filter((a) => a.id !== body.id));
        broadcast("automations", null);
        return json(res, 200, { ok: true });
      case "/api/automations/run": {
        const a = listAutomations().find((x) => x.id === body.id);
        if (!a) return json(res, 404, { error: "Not found." });
        if (autoRunning) return json(res, 409, { error: "Another automation is running." });
        void runAutomation(a);
        return json(res, 202, { ok: true });
      }
      case "/api/browser/result": {
        const done = bridge.result(String(body.id), body.ok === true, typeof body.output === "string" ? body.output : "");
        return json(res, done ? 200 : 404, { ok: done });
      }
      case "/api/upload": {
        const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data ?? ""));
        if (!m) return json(res, 400, { error: "Only PNG, JPEG, WebP or GIF images." });
        const dir = join(ws.root, ".omega", "uploads");
        mkdirSync(dir, { recursive: true });
        const name = `${Date.now()}-${String(body.name ?? "image").replace(/[^\w.-]/g, "_").replace(/\.\w+$/, "").slice(0, 40)}.${m[1] === "jpeg" ? "jpg" : m[1]}`;
        writeFileSync(join(dir, name), Buffer.from(m[2], "base64"));
        return json(res, 200, { path: `.omega/uploads/${name}` });
      }
      case "/api/undo": {
        if (!idle()) return;
        const msg = body.file ? await undoFile(ws.root, String(body.file)) : body.commit ? await undoCommit(ws.root, String(body.commit)) : "Nothing to undo.";
        send("notice", msg);
        broadcast("files_changed", null);
        return json(res, 200, { ok: true, message: msg });
      }
      case "/api/answer": {
        const fn = answers.get(String(body.id));
        if (!fn) return json(res, 404, { error: "That question was already answered." });
        answers.delete(String(body.id));
        const text = String(body.text ?? "").slice(0, 2000);
        fn(text);
        send("answered", { id: body.id, text });
        return json(res, 200, { ok: true });
      }
      case "/api/approve": {
        const fn = waiting.get(String(body.id));
        if (!fn) return json(res, 404, { error: "That question was already answered." });
        waiting.delete(String(body.id));
        fn(body.yes === true);
        send("approved", { id: body.id, yes: body.yes === true });
        return json(res, 200, { ok: true });
      }
    }
    return json(res, 404, { error: "Not found." });
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  process.on("exit", () => {
    session.procs.stopAll();
    chat.messages = session.messages;
    saveChat(ws.root, chat);
  });
  const url = `http://localhost:${port}/?t=${token}`;
  opts.open?.(url);
  return {
    url,
    close: () =>
      new Promise<void>((r) => {
        clearInterval(scheduler);
        autoCtrl.abort();
        preview.close();
        for (const c of clients) c.end();
        server.close(() => r());
      }),
  };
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

function file(res: ServerResponse, name: string, type: string) {
  const f = join(ASSETS, name);
  if (!existsSync(f)) return json(res, 404, { error: "Not found." });
  res.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
  res.end(readFileSync(f));
}

function html(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    // The page may frame only local previews; only Omega's Chrome extension may frame the page.
    "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-src http://localhost:* http://127.0.0.1:*; manifest-src 'self'; worker-src 'self'; frame-ancestors 'self' chrome-extension:",
    "referrer-policy": "no-referrer",
  });
  res.end(body);
}
