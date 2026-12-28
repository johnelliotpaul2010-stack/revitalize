// Test helper: starts a separate headless Chrome, loads the Cobalt extension through the DevTools protocol
// (Chrome 137+ ignores --load-extension), and opens its panel. Usage:
//   node scripts/chrome-with-extension.mjs <extension dir> "?addr=<encoded cobalt address>" <profile dir> <debug port>
import { spawn } from "node:child_process";
const [extPath, panelQuery, profile, port] = process.argv.slice(2);
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-pipe", `--remote-debugging-port=${port}`,
  "--enable-unsafe-extension-debugging", "--no-first-run", "--window-size=1280,900", "about:blank",
], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
const out = chrome.stdio[3], inp = chrome.stdio[4];
let buf = "", id = 0; const wait = new Map();
inp.on("data", (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf("\0")) >= 0) {
    const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (msg.id && wait.has(msg.id)) wait.get(msg.id)(msg);
  }
});
const send = (method, params = {}) => new Promise((r) => { const n = ++id; wait.set(n, r); out.write(JSON.stringify({ id: n, method, params }) + "\0"); });
const r = await send("Extensions.loadUnpacked", { path: extPath });
if (!r.result) { console.log("LOAD FAILED", JSON.stringify(r.error)); process.exit(1); }
const extId = r.result.id;
console.log("EXTENSION", extId);
const t = await send("Target.createTarget", { url: `chrome-extension://${extId}/panel.html${panelQuery}` });
console.log("PANEL", JSON.stringify(t.result || t.error));
process.on("SIGTERM", () => { chrome.kill(); process.exit(0); });
setInterval(() => {}, 1 << 30);
