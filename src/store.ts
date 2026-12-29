// Omega's own files: projects (folders of apps), saved chats per project, automations, and the
// sign-in token for the website. Everything lives on this computer.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import type { Message } from "./llm.ts";

export const HOME = process.env.OMEGA_HOME || join(homedir(), ".omega");
export const PROJECTS_DIR = process.env.OMEGA_PROJECTS || join(homedir(), "Omega Projects");

function readJson<T>(file: string, fallback: T): T {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(file: string, value: unknown, mode?: number) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 1), mode ? { mode } : undefined);
}

/** The website's secret, kept between runs so an installed app keeps working. */
export function webToken(): string {
  const f = join(HOME, "token");
  if (existsSync(f)) {
    const t = readFileSync(f, "utf8").trim();
    if (t.length >= 24) return t;
  }
  const t = randomBytes(24).toString("base64url");
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  writeFileSync(f, t, { mode: 0o600 });
  chmodSync(f, 0o600);
  return t;
}

// ---------- projects ----------
export type Project = { name: string; path: string; updated: number };

const RECENT = join(HOME, "recent.json");

/** Folders Omega may switch to: anything in the projects folder, plus folders it was started in. */
export function rememberFolder(path: string) {
  const list = readJson<string[]>(RECENT, []).filter((p) => p !== path);
  writeJson(RECENT, [path, ...list].slice(0, 30));
}

export function allowedFolder(path: string): boolean {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    return false;
  }
  const base = existsSync(PROJECTS_DIR) ? realpathSync(PROJECTS_DIR) : PROJECTS_DIR;
  return real.startsWith(base + sep) || readJson<string[]>(RECENT, []).includes(real);
}

export function listProjects(current: string): Project[] {
  const seen = new Set<string>();
  const out: Project[] = [];
  const add = (path: string) => {
    try {
      const real = realpathSync(path);
      if (seen.has(real) || !statSync(real).isDirectory()) return;
      seen.add(real);
      const marker = join(real, ".omega");
      out.push({ name: basename(real), path: real, updated: statSync(existsSync(marker) ? marker : real).mtimeMs });
    } catch {
      /* gone */
    }
  };
  add(current);
  if (existsSync(PROJECTS_DIR)) for (const d of readdirSync(PROJECTS_DIR, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith(".")) add(join(PROJECTS_DIR, d.name));
  for (const p of readJson<string[]>(RECENT, [])) if (existsSync(p)) add(p);
  return out.sort((a, b) => (a.path === current ? -1 : b.path === current ? 1 : b.updated - a.updated));
}

/** A new, empty project folder in ~/Omega Projects (name made safe and unique). */
export function createProject(name: string): string {
  const clean = name.trim().replace(/[^\w .-]/g, "").replace(/\s+/g, " ").slice(0, 50).trim() || "New app";
  mkdirSync(PROJECTS_DIR, { recursive: true });
  let dir = join(PROJECTS_DIR, clean), n = 2;
  while (existsSync(dir)) dir = join(PROJECTS_DIR, `${clean} ${n++}`);
  mkdirSync(dir);
  return realpathSync(dir);
}

// ---------- chats (per project, in .omega/chats) ----------
export type ChatEvent = { type: string; data: unknown; at: number };
export type Chat = { id: string; title: string; created: number; updated: number; events: ChatEvent[]; messages: Message[] };

const chatDir = (root: string) => join(root, ".omega", "chats");

export function newChat(): Chat {
  return { id: `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`, title: "New chat", created: Date.now(), updated: Date.now(), events: [], messages: [] };
}

export function saveChat(root: string, chat: Chat) {
  if (!chat.events.length) return; // don't keep empty chats
  writeJson(join(chatDir(root), `${chat.id}.json`), { ...chat, events: chat.events.slice(-3000) });
}

export function loadChat(root: string, id: string): Chat | null {
  if (!/^[a-z0-9]+$/.test(id)) return null;
  return readJson<Chat | null>(join(chatDir(root), `${id}.json`), null);
}

export function listChats(root: string): { id: string; title: string; updated: number }[] {
  const dir = chatDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      // Read only the head of each file for its title and time.
      const c = readJson<Partial<Chat>>(join(dir, f), {});
      return { id: f.slice(0, -5), title: c.title ?? "Chat", updated: c.updated ?? 0 };
    })
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 200);
}

// ---------- automations ----------
export type Automation = {
  id: string;
  project: string;
  goal: string;
  every: "hour" | "day" | "week";
  at?: string; // "09:00" for day/week
  maxTasks: number;
  lastRun?: number;
  lastResult?: string;
  paused?: boolean;
};
const AUTOS = join(HOME, "automations.json");

export function listAutomations(): Automation[] {
  return readJson<Automation[]>(AUTOS, []);
}
export function saveAutomations(list: Automation[]) {
  writeJson(AUTOS, list);
}

/** When an automation should next run, after `from`. */
export function nextRun(a: Automation, from = a.lastRun ?? 0): number {
  if (a.every === "hour") return from ? from + 3600_000 : Date.now();
  const [h, m] = (a.at ?? "09:00").split(":").map(Number);
  const d = new Date(Math.max(from, Date.now() - 60_000));
  d.setHours(h || 0, m || 0, 0, 0);
  const step = a.every === "week" ? 7 : 1;
  while (d.getTime() <= from || d.getTime() < Date.now() - 60_000) d.setDate(d.getDate() + step);
  return d.getTime();
}
