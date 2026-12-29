// Lets Omega research on the internet: search the web, or read a public page as plain text.
// Only Omega's own page may use it; private and local addresses are refused; answers are text only.
const PER_MINUTE = 30;
const seen = new Map();
const PRIVATE = /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1\]?|\[?f[cd]|\[?fe80)/i;

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x?([0-9a-f]+);/gi, (m, n) => { const c = parseInt(n, /x/i.test(m) ? 16 : 10); return c > 31 && c < 0x10ffff ? String.fromCodePoint(c) : " "; }).replace(/&nbsp;/g, " ");
function toText(html) {
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || "").trim();
  let body = html.replace(/<(script|style|noscript|svg|nav|footer|iframe)[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  body = body.replace(/<(h[1-6])[^>]*>/gi, "\n\n## ").replace(/<\/(p|div|li|h[1-6]|tr|section|article|br)>/gi, "\n").replace(/<li[^>]*>/gi, "\n- ").replace(/<br\s*\/?>/gi, "\n");
  body = decode(body.replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
  return { title, text: body };
}
// Search uses services that openly offer programmatic access (no scraping of search pages).
const UA = { "user-agent": "OmegaAI/1.0 (+https://omega-ai-1gc.pages.dev)", accept: "application/json" };
const getJson = (u) => fetch(u, { headers: UA, signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const strip = (s) => decode(String(s || "").replace(/<[^>]+>/g, "")).trim();
async function search(q) {
  const e = encodeURIComponent(q);
  const codey = /\b(js|javascript|css|html|python|react|node|npm|api|error|function|code|sql|typescript|vue|svelte|regex|git|rust|go|java|bash|vite|next\.?js|tailwind|library|framework)\b/i.test(q);
  const [wiki, ddg, so, npm, gh] = await Promise.all([
    getJson(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${e}&srlimit=5&format=json&origin=*`),
    getJson(`https://api.duckduckgo.com/?q=${e}&format=json&no_html=1&skip_disambig=1`),
    codey ? getJson(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${e}&site=stackoverflow&pagesize=4`) : null,
    /\b(npm|package|library|librar(y|ies))\b/i.test(q) ? getJson(`https://registry.npmjs.org/-/v1/search?text=${e}&size=4`) : null,
    codey ? getJson(`https://api.github.com/search/repositories?q=${e}&sort=stars&per_page=4`) : null,
  ]);
  const out = [];
  if (ddg?.AbstractText) out.push({ title: ddg.Heading || q, url: ddg.AbstractURL, snippet: ddg.AbstractText.slice(0, 400) });
  for (const t of (ddg?.Results || []).slice(0, 2)) if (t.FirstURL) out.push({ title: strip(t.Text), url: t.FirstURL, snippet: "" });
  const code = [];
  for (const r of gh?.items || []) code.push({ title: `${r.full_name} (GitHub, ★${r.stargazers_count})`, url: r.html_url, snippet: r.description || "" });
  for (const r of wiki?.query?.search || []) out.push({ title: r.title + " (Wikipedia)", url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(r.title.replace(/ /g, "_")), snippet: strip(r.snippet) });
  for (const r of so?.items || []) code.push({ title: strip(r.title) + " (Stack Overflow)", url: r.link, snippet: `${r.is_answered ? "answered" : "unanswered"}, score ${r.score}, tags: ${(r.tags || []).join(", ")}` });
  for (const r of npm?.objects || []) code.push({ title: `${r.package.name} (npm)`, url: r.package.links?.npm || `https://www.npmjs.com/package/${r.package.name}`, snippet: r.package.description || "" });
  for (const t of (ddg?.RelatedTopics || []).flatMap((x) => x.Topics || [x]).slice(0, 4)) if (t.FirstURL && t.Text) out.push({ title: strip(t.Text).slice(0, 90), url: t.FirstURL, snippet: strip(t.Text) });
  if (codey) out.unshift(...code); else out.push(...code);
  const seenUrl = new Set();
  return out.filter((r) => r.url && !seenUrl.has(r.url) && seenUrl.add(r.url)).slice(0, 10);
}

export async function onRequestPost({ request }) {
  const here = new URL(request.url), origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== here.host) return new Response("Forbidden", { status: 403 });
  const ip = request.headers.get("cf-connecting-ip") || "?", now = Date.now();
  const recent = (seen.get(ip) || []).filter((t) => now - t < 60000);
  if (recent.length >= PER_MINUTE) return Response.json({ error: "Too many web requests this minute; wait a moment." }, { status: 429 });
  recent.push(now); seen.set(ip, recent); if (seen.size > 5000) seen.clear();
  let j; try { j = await request.json(); } catch { return Response.json({ error: "Bad request" }, { status: 400 }); }
  try {
    if (typeof j.search === "string" && j.search.trim()) return Response.json({ results: await search(j.search.trim().slice(0, 300)) });
    let u; try { u = new URL(String(j.url || "")); } catch { return Response.json({ error: "That isn't a web address." }, { status: 400 }); }
    if (!/^https?:$/.test(u.protocol) || PRIVATE.test(u.hostname) || u.port && !["80", "443"].includes(u.port)) return Response.json({ error: "Only public web pages can be read." }, { status: 400 });
    const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 (compatible; OmegaAI/1.0)", accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5" }, redirect: "follow", signal: AbortSignal.timeout(12000) });
    const type = r.headers.get("content-type") || "";
    if (!/text|json|xml|javascript/.test(type)) return Response.json({ error: `That address is a ${type.split(";")[0] || "file"}, not a page.`, status: r.status });
    const raw = (await r.text()).slice(0, 2_000_000);
    const page = /html/.test(type) ? toText(raw) : { title: "", text: raw };
    return Response.json({ url: r.url, status: r.status, title: page.title, text: page.text.slice(0, 24000), cut: page.text.length > 24000 });
  } catch (e) {
    return Response.json({ error: "Couldn't reach it: " + String(e.message || e).slice(0, 120) }, { status: 502 });
  }
}
