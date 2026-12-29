// Omega accounts: sign up / sign in with email and password, and keep each person's projects and
// memory in sync across their devices. Passwords are stored only as salted PBKDF2 hashes; sessions
// are random tokens in an HttpOnly cookie (only their hash is stored).
const COOKIE = "omega_sid";
const DAYS = 30;
const MAX_ITEM = 1_800_000, MAX_ITEMS = 300;
const tries = new Map();

const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
async function hashPw(pw, salt) {
  const k = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, k, 256));
}
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const cookie = (v, maxAge) => `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

let ready = false;
async function setup(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS items (user_id TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (user_id, key))"),
  ]);
  ready = true;
}
async function who(db, request) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`).exec(request.headers.get("cookie") || "");
  if (!m) return null;
  return db.prepare("SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?").bind(await sha(m[1]), Date.now()).first();
}
async function startSession(db, userId) {
  const token = rand(32);
  await db.prepare("INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)").bind(await sha(token), userId, Date.now() + DAYS * 864e5).run();
  return cookie(token, DAYS * 86400);
}
function limited(ip, max = 10) {
  const now = Date.now(), t = (tries.get(ip) || []).filter((x) => now - x < 15 * 60000);
  if (t.length >= max) return true;
  t.push(now); tries.set(ip, t); if (tries.size > 5000) tries.clear();
  return false;
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host) return json({ error: "Forbidden" }, 403);
  const db = env.DB;
  if (!db) return json({ error: "Accounts aren't switched on yet." }, 503);
  await setup(db);
  if (Number(request.headers.get("content-length") || 0) > 2_000_000) return json({ error: "Too large" }, 413);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request" }, 400); }
  const ip = request.headers.get("cf-connecting-ip") || "?";

  switch (b.action) {
    case "signup": {
      const email = String(b.email || "").trim().toLowerCase(), pw = String(b.password || ""), name = String(b.name || "").trim().slice(0, 60);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json({ error: "Enter a valid email." }, 400);
      if (pw.length < 8) return json({ error: "Use a password of at least 8 characters." }, 400);
      if (limited(ip, 5)) return json({ error: "Too many tries. Wait 15 minutes." }, 429);
      if (await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first()) return json({ error: "There's already an account with that email. Sign in instead." }, 409);
      const id = rand(12), salt = rand(16);
      await db.prepare("INSERT INTO users (id, email, name, salt, hash, created) VALUES (?, ?, ?, ?, ?, ?)").bind(id, email, name || email.split("@")[0], salt, await hashPw(pw, salt), Date.now()).run();
      return json({ user: { email, name: name || email.split("@")[0] } }, 200, { "set-cookie": await startSession(db, id) });
    }
    case "login": {
      const email = String(b.email || "").trim().toLowerCase(), pw = String(b.password || "");
      if (limited(ip)) return json({ error: "Too many tries. Wait 15 minutes." }, 429);
      const u = await db.prepare("SELECT id, email, name, salt, hash FROM users WHERE email = ?").bind(email).first();
      const h = await hashPw(pw, u ? u.salt : "no-user-salt");
      if (!u || !same(h, u.hash)) return json({ error: "Wrong email or password." }, 401);
      return json({ user: { email: u.email, name: u.name } }, 200, { "set-cookie": await startSession(db, u.id) });
    }
    case "logout": {
      const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`).exec(request.headers.get("cookie") || "");
      if (m) await db.prepare("DELETE FROM sessions WHERE token = ?").bind(await sha(m[1])).run();
      return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });
    }
    case "me": {
      const u = await who(db, request);
      return json({ user: u ? { email: u.email, name: u.name } : null });
    }
    case "pull": {
      const u = await who(db, request); if (!u) return json({ error: "Not signed in." }, 401);
      const since = Number(b.since) || 0;
      const r = await db.prepare("SELECT key, body, updated FROM items WHERE user_id = ? AND updated > ?").bind(u.id, since).all();
      return json({ items: r.results });
    }
    case "push": {
      const u = await who(db, request); if (!u) return json({ error: "Not signed in." }, 401);
      const key = String(b.key || ""), body = typeof b.body === "string" ? b.body : "";
      if (!/^(memory|project:[a-z0-9]{4,40})$/.test(key)) return json({ error: "Bad key" }, 400);
      if (body.length > MAX_ITEM) return json({ error: "This project is too big to sync (over ~1.8 MB)." }, 413);
      if (b.deleted) { await db.prepare("DELETE FROM items WHERE user_id = ? AND key = ?").bind(u.id, key).run(); return json({ ok: true }); }
      const count = await db.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?").bind(u.id).first();
      if (count.n >= MAX_ITEMS && !(await db.prepare("SELECT 1 FROM items WHERE user_id = ? AND key = ?").bind(u.id, key).first())) return json({ error: "Too many projects to sync." }, 413);
      const updated = Number(b.updated) || Date.now();
      await db.prepare("INSERT INTO items (user_id, key, body, updated) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET body = excluded.body, updated = excluded.updated WHERE excluded.updated >= items.updated").bind(u.id, key, body, updated).run();
      return json({ ok: true });
    }
  }
  return json({ error: "Unknown action" }, 400);
}
