// Side panel: shows Cobalt's page and carries out its browser actions in "Cobalt's tab".
import { snapshot, clickElement, typeInto, scrollPage } from "./page-tools.js";

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let conn = null; // { base, token }
let cobaltTab = null; // the tab Cobalt opened and works in
let stopped = false;

/** Only a Cobalt address on this computer is accepted. */
function parseAddress(raw) {
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const t = u.searchParams.get("t");
  if (u.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(u.hostname) || !t) return null;
  return { base: `http://${u.host}`, token: t };
}

function status(text, state) {
  $("status").textContent = text;
  $("dot").className = "dot" + (state ? " " + state : "");
}

async function api(path, body) {
  const r = await fetch(conn.base + path, {
    method: body ? "POST" : "GET",
    headers: { "x-cobalt-token": conn.token, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

async function connect(c) {
  conn = c;
  stopped = false;
  await api("/api/state"); // throws if the address or code is wrong, or Cobalt isn't running
  await chrome.storage.local.set({ cobalt: c });
  $("setup").hidden = true;
  $("bar").hidden = false;
  const frame = document.createElement("iframe");
  frame.src = `${c.base}/?t=${encodeURIComponent(c.token)}`;
  frame.title = "Cobalt";
  $("main").replaceChildren(frame);
  status("Connected · Cobalt can use a Chrome tab", "on");
  bridgeLoop();
}

// ---------- the bridge: wait for an action, do it, report back ----------
async function bridgeLoop() {
  let failures = 0;
  while (!stopped) {
    try {
      const { action } = await api("/api/browser/next");
      failures = 0;
      if (!action) continue;
      status(`Working: ${action.action}`, "work");
      let ok = true, output;
      try {
        output = await perform(action.action, action.args || {});
      } catch (e) {
        ok = false;
        output = String(e && e.message || e);
      }
      if (typeof output === "string" && /^(Refused|No element|Can't)/.test(output)) ok = false;
      await api("/api/browser/result", { id: action.id, ok, output: String(output) });
      status("Connected · Cobalt can use a Chrome tab", "on");
    } catch {
      failures++;
      status(failures > 2 ? "Can't reach Cobalt. Is `cobalt web` still running?" : "Reconnecting…", "");
      await sleep(Math.min(10_000, 1500 * failures));
    }
  }
}

async function tabAlive(id) {
  try {
    const t = await chrome.tabs.get(id);
    return !!t;
  } catch {
    return false;
  }
}

/** The tab to act on: Cobalt's own tab if it has one, else the tab you're looking at. */
async function workTab() {
  if (cobaltTab && (await tabAlive(cobaltTab))) return cobaltTab;
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!t || !/^https?:/.test(t.url || "")) throw new Error("Can't use this tab (Cobalt only works on normal web pages). Ask Cobalt to open an address first.");
  return t.id;
}

async function waitForLoad(tabId, ms = 20_000) {
  const end = Date.now() + ms;
  await sleep(300);
  while (Date.now() < end) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === "complete") return;
    await sleep(250);
  }
}

async function run(tabId, func, args = []) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return res && res.result;
}

async function perform(action, a) {
  if (action === "open") {
    const url = String(a.url || "");
    if (!/^https?:\/\//i.test(url)) return "Can't open that: only http and https addresses.";
    if (cobaltTab && (await tabAlive(cobaltTab))) await chrome.tabs.update(cobaltTab, { url, active: true });
    else cobaltTab = (await chrome.tabs.create({ url, active: true })).id;
    await waitForLoad(cobaltTab);
    await sleep(400); // let scripts on the page settle
    return run(cobaltTab, snapshot);
  }
  const tabId = await workTab();
  if (action === "read") return run(tabId, snapshot);
  if (action === "click") {
    const r = await run(tabId, clickElement, [Number(a.element)]);
    if (r !== "ok") return r;
    await sleep(600);
    await waitForLoad(tabId);
    return run(tabId, snapshot);
  }
  if (action === "type") {
    const r = await run(tabId, typeInto, [Number(a.element), String(a.text ?? ""), !!a.submit]);
    if (r !== "ok") return r;
    await sleep(a.submit ? 700 : 150);
    if (a.submit) await waitForLoad(tabId);
    return run(tabId, snapshot);
  }
  if (action === "scroll") {
    await run(tabId, scrollPage, [a.direction === "up" ? "up" : "down"]);
    await sleep(250);
    return run(tabId, snapshot);
  }
  if (action === "screenshot") {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await sleep(300);
    return chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 70 });
  }
  if (action === "reload") {
    await chrome.tabs.reload(tabId);
    await waitForLoad(tabId);
    await sleep(300);
    return run(tabId, snapshot);
  }
  if (action === "back") {
    await chrome.tabs.goBack(tabId);
    await waitForLoad(tabId);
    return run(tabId, snapshot);
  }
  return `Can't do "${action}".`;
}

// ---------- setup ----------
$("connect").onclick = async () => {
  const c = parseAddress($("addr").value);
  $("err").textContent = "";
  if (!c) return ($("err").textContent = "That isn't a Cobalt address. It should look like http://localhost:4100/?t=…");
  try {
    await connect(c);
  } catch {
    $("err").textContent = "Couldn't reach Cobalt at that address. Is `cobalt web` running, and is the code complete?";
  }
};
$("addr").addEventListener("keydown", (e) => e.key === "Enter" && $("connect").click());
$("disconnect").onclick = async () => {
  stopped = true;
  await chrome.storage.local.remove("cobalt");
  location.reload();
};

// Reconnect to the last address (a new `cobalt web` run gets a new code, so this may fail; then show setup).
const params = new URLSearchParams(location.search);
const fromUrl = params.get("addr") && parseAddress(params.get("addr"));
const saved = fromUrl || (await chrome.storage.local.get("cobalt")).cobalt;
if (saved) {
  connect(saved).catch(() => {
    $("err").textContent = "Cobalt was restarted, so it has a new address. Paste the new one.";
  });
}
