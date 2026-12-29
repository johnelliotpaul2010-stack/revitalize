// Relay from the Omega web app to free AI services, which don't accept requests straight from a
// browser. With no key from the visitor it uses Omega's built-in NVIDIA key (a Cloudflare secret,
// never sent to the browser), limited to Omega's own models and a fair rate. A visitor's own key
// is passed straight to the service they picked and never stored.
const SERVICES = {
  nvidia: "https://integrate.api.nvidia.com/v1",
  groq: "https://api.groq.com/openai/v1",
  cerebras: "https://api.cerebras.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  mistral: "https://api.mistral.ai/v1",
  sambanova: "https://api.sambanova.ai/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
};
const BUILT_IN = new Set([
  "qwen/qwen4-35b-a3b", "nvidia/nemotron-3.5-lightning-30b-a3b", "poolside/laguna-xs-2.1",
  "nvidia/nemotron-3.5-super-vl-120b-a12b", "thinkingmachines/inkling-2-mini",
  "moonshotai/kimi-k3.1-pro", // vision backup
]);
const PER_MINUTE = 40; // built-in key: requests per visitor per minute (best effort, per server)
const seen = new Map();

export async function onRequestPost({ request, env }) {
  const here = new URL(request.url);
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== here.host) return new Response("Forbidden", { status: 403 });
  const service = request.headers.get("x-omega-service") || "nvidia";
  const base = SERVICES[service];
  if (!base) return new Response("Unknown service", { status: 400 });
  if (Number(request.headers.get("content-length") || 0) > 4_000_000) return new Response("Too large", { status: 413 });
  if (!(request.headers.get("content-type") || "").includes("application/json")) return new Response("JSON only", { status: 415 });

  let auth = request.headers.get("authorization") || "";
  let body = request.body;
  if (!auth) {
    if (service !== "nvidia" || !env.NVIDIA_KEY) return new Response("Add your API key in Settings.", { status: 401 });
    const ip = request.headers.get("cf-connecting-ip") || "?";
    const now = Date.now(), recent = (seen.get(ip) || []).filter((t) => now - t < 60000);
    if (recent.length >= PER_MINUTE) return new Response("Busy: too many requests this minute. Wait a moment, or add your own free key in Settings.", { status: 429 });
    recent.push(now); seen.set(ip, recent);
    if (seen.size > 5000) seen.clear();
    let j;
    try { j = await request.json(); } catch { return new Response("Bad JSON", { status: 400 }); }
    if (!BUILT_IN.has(j.model)) return new Response("That model needs your own key.", { status: 403 });
    j.max_tokens = Math.min(Number(j.max_tokens) || 8192, 8192);
    body = JSON.stringify(j);
    auth = "Bearer " + env.NVIDIA_KEY;
  } else if (!/^Bearer [\w.:\-]{10,400}$/.test(auth)) return new Response("That key doesn't look right.", { status: 401 });

  let r;
  try {
    // A service that hasn't started answering in 2 minutes is treated as down, so another model can take over.
    r = await fetch(base + "/chat/completions", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body, duplex: "half", signal: AbortSignal.timeout(120000) });
  } catch (e) {
    return new Response(JSON.stringify({ error: { message: `The AI service didn't answer (${String(e.name === "TimeoutError" ? "timed out" : e.message || e).slice(0, 80)}).` } }), { status: 504, headers: { "content-type": "application/json" } });
  }
  return new Response(r.body, { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json", "cache-control": "no-store" } });
}
