// Publish a project as a live share link (signed-in people only). The site is served from /s/<id>/
// fully walled off (CSP sandbox), so it can't touch Omega or anyone's account.
const MAX_BYTES = 1_500_000, MAX_FILES = 60, PER_HOUR = 20;
const tries = new Map();
const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function who(db, request) {
  const m = /(?:^|;\s*)omega_sid=([a-f0-9]{64})/.exec(request.headers.get("cookie") || "");
  if (!m) return null;
  return db.prepare("SELECT u.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?").bind(await sha(m[1]), Date.now()).first();
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host) return json({ error: "Forbidden" }, 403);
  const db = env.DB;
  if (!db) return json({ error: "Publishing isn't switched on yet." }, 503);
  await db.prepare("CREATE TABLE IF NOT EXISTS sites (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project TEXT NOT NULL, files TEXT NOT NULL, updated INTEGER NOT NULL)").run();
  const u = await who(db, request);
  if (!u) return json({ error: "Sign in to publish." }, 401);
  const now = Date.now(), t = (tries.get(u.id) || []).filter((x) => now - x < 3600000);
  if (t.length >= PER_HOUR) return json({ error: "Too many publishes this hour." }, 429);
  t.push(now); tries.set(u.id, t);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request" }, 400); }
  if (b.unpublish) { await db.prepare("DELETE FROM sites WHERE user_id = ? AND project = ?").bind(u.id, String(b.project || "")).run(); return json({ ok: true }); }
  const files = b.files && typeof b.files === "object" ? b.files : {};
  const names = Object.keys(files);
  if (!names.length || !("index.html" in files)) return json({ error: "The project needs an index.html." }, 400);
  if (names.length > MAX_FILES || names.some((n) => !/^[\w][\w.\-/]{0,120}$/.test(n) || n.includes(".."))) return json({ error: "Too many files or odd file names." }, 400);
  const body = JSON.stringify(files);
  if (body.length > MAX_BYTES) return json({ error: "Too big to publish (over 1.5 MB)." }, 413);
  const project = String(b.project || "").slice(0, 40);
  const existing = await db.prepare("SELECT id FROM sites WHERE user_id = ? AND project = ?").bind(u.id, project).first();
  const id = existing?.id || hex(crypto.getRandomValues(new Uint8Array(6)));
  await db.prepare("INSERT INTO sites (id, user_id, project, files, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET files = excluded.files, updated = excluded.updated").bind(id, u.id, project, body, now).run();
  return json({ url: `${new URL(request.url).origin}/s/${id}/` });
}
