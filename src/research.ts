// Internet research for the agent: search through services that openly offer programmatic access
// (Wikipedia, DuckDuckGo instant answers, Stack Overflow, npm), and read any web page as plain text.
const UA = { "user-agent": "OmegaAI/1.0 (+https://omega-ai-1gc.pages.dev)" };

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ")
    .replace(/&#x?([0-9a-f]+);/gi, (m, n) => { const c = parseInt(n, /x/i.test(m) ? 16 : 10); return c > 31 && c < 0x10ffff ? String.fromCodePoint(c) : " "; });
const strip = (s: unknown) => decode(String(s ?? "").replace(/<[^>]+>/g, "")).trim();

export function pageText(html: string) {
  const title = strip((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || "");
  let body = html.replace(/<(script|style|noscript|svg|nav|footer|iframe)[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  body = body.replace(/<(h[1-6])[^>]*>/gi, "\n\n## ").replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n").replace(/<li[^>]*>/gi, "\n- ").replace(/<br\s*\/?>/gi, "\n");
  return { title, text: decode(body.replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim() };
}

async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  try {
    const r = await fetch(url, { headers: { ...UA, accept: "application/json" }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export interface Hit { title: string; url: string; snippet: string }

export async function webSearch(q: string, signal?: AbortSignal): Promise<Hit[]> {
  const e = encodeURIComponent(q);
  const codey = /\b(js|javascript|css|html|python|react|node|npm|api|error|function|code|sql|typescript|vue|svelte|regex|git|rust|go|java|c\+\+|bash|vite|next\.?js|tailwind|library|framework)\b/i.test(q);
  const [wiki, ddg, so, npm, gh] = await Promise.all([
    getJson(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${e}&srlimit=5&format=json`, signal),
    getJson(`https://api.duckduckgo.com/?q=${e}&format=json&no_html=1&skip_disambig=1`, signal),
    codey ? getJson(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${e}&site=stackoverflow&pagesize=4`, signal) : null,
    /\b(npm|package|library|libraries)\b/i.test(q) ? getJson(`https://registry.npmjs.org/-/v1/search?text=${e}&size=4`, signal) : null,
    codey ? getJson(`https://api.github.com/search/repositories?q=${e}&sort=stars&per_page=4`, signal) : null,
  ]);
  const out: Hit[] = [];
  if (ddg?.AbstractText) out.push({ title: ddg.Heading || q, url: ddg.AbstractURL, snippet: String(ddg.AbstractText).slice(0, 400) });
  for (const t of (ddg?.Results || []).slice(0, 2)) if (t.FirstURL) out.push({ title: strip(t.Text), url: t.FirstURL, snippet: "" });
  const code: Hit[] = [];
  for (const r of gh?.items || []) code.push({ title: `${r.full_name} (GitHub, ★${r.stargazers_count})`, url: r.html_url, snippet: r.description || "" });
  for (const r of wiki?.query?.search || []) out.push({ title: `${r.title} (Wikipedia)`, url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(String(r.title).replace(/ /g, "_")), snippet: strip(r.snippet) });
  for (const r of so?.items || []) code.push({ title: `${strip(r.title)} (Stack Overflow)`, url: r.link, snippet: `${r.is_answered ? "answered" : "unanswered"}, score ${r.score}` });
  for (const r of npm?.objects || []) code.push({ title: `${r.package.name} (npm)`, url: r.package.links?.npm || `https://www.npmjs.com/package/${r.package.name}`, snippet: r.package.description || "" });
  for (const t of (ddg?.RelatedTopics || []).flatMap((x: any) => x.Topics || [x]).slice(0, 4)) if (t.FirstURL && t.Text) out.push({ title: strip(t.Text).slice(0, 90), url: t.FirstURL, snippet: strip(t.Text) });
  if (codey) out.unshift(...code); else out.push(...code);
  const seen = new Set<string>();
  return out.filter((r) => r.url && !seen.has(r.url) && (seen.add(r.url), true)).slice(0, 10);
}

export async function readWebpage(url: string, signal?: AbortSignal): Promise<{ url: string; status: number; title: string; text: string; cut: boolean } | { error: string }> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { error: "That isn't a web address." };
  }
  if (!/^https?:$/.test(u.protocol)) return { error: "Only http and https pages can be read." };
  try {
    const r = await fetch(u, { headers: { ...UA, accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5" }, redirect: "follow", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) });
    const type = r.headers.get("content-type") || "";
    if (!/text|json|xml|javascript/.test(type)) return { error: `That address is a ${type.split(";")[0] || "file"}, not a page.` };
    const raw = (await r.text()).slice(0, 2_000_000);
    const page = /html/.test(type) ? pageText(raw) : { title: "", text: raw };
    return { url: r.url, status: r.status, title: page.title, text: page.text.slice(0, 24000), cut: page.text.length > 24000 };
  } catch (e) {
    return { error: "Couldn't reach it: " + String((e as Error).message).slice(0, 120) };
  }
}
