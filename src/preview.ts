// Serves the current project's files for the live preview, on its own port so the app being built
// runs on a different origin from Omega (its scripts can't reach Omega's controls). Read-only;
// hidden files and secret-looking files are never served; only answers to localhost.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
  ".mp3": "audio/mpeg", ".mp4": "video/mp4", ".wasm": "application/wasm",
};
const SECRET = /(^|\/)(\.[^/]*|node_modules|.*\.(pem|key)|id_rsa.*|credentials.*|secrets?\..*)(\/|$)/i;

export function startPreview(port: number, root: () => string) {
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? "").toLowerCase();
    if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) return void res.writeHead(403).end();
    const base = root();
    let rel: string;
    try {
      rel = normalize(decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)).replace(/^[/\\]+/, "");
    } catch {
      return void res.writeHead(400).end();
    }
    if (rel.split(sep).includes("..") || SECRET.test(rel)) return void res.writeHead(404).end("Not found");
    let file = join(base, rel);
    // Common layouts: a built site in dist/ or public/, or index.html at the top.
    if (!rel) for (const c of ["index.html", "dist/index.html", "public/index.html", "build/index.html"]) if (existsSync(join(base, c))) { file = join(base, c); break; }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!file.startsWith(base + sep) || !existsSync(file)) {
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      return void res.end(`<body style="font:15px system-ui;color:#888;display:grid;place-items:center;height:90vh;margin:0"><div style="text-align:center">Nothing to preview yet.<br><small>When Omega builds a page (index.html), it shows up here.</small></div></body>`);
    }
    res.writeHead(200, { "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(readFileSync(file));
  });
  return new Promise<{ url: string; close: () => void }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ url: `http://localhost:${port}/`, close: () => server.close() }));
  });
}
