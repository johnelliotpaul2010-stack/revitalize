// Relay from the Omega web app to free AI services, which don't accept requests straight from a
// browser. It stores nothing: each visitor's own key comes with their request and goes only to the
// AI service they picked. Only Omega's own page may use it, and only these services can be reached.
const SERVICES = {
  nvidia: "https://integrate.api.nvidia.com/v1",
  groq: "https://api.groq.com/openai/v1",
  cerebras: "https://api.cerebras.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  mistral: "https://api.mistral.ai/v1",
  sambanova: "https://api.sambanova.ai/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
};

export async function onRequestPost({ request }) {
  const here = new URL(request.url);
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== here.host) return new Response("Forbidden", { status: 403 });
  const base = SERVICES[request.headers.get("x-omega-service") || "nvidia"];
  if (!base) return new Response("Unknown service", { status: 400 });
  const auth = request.headers.get("authorization") || "";
  if (!/^Bearer [\w.:\-]{10,400}$/.test(auth)) return new Response("Add your API key in Settings.", { status: 401 });
  if (Number(request.headers.get("content-length") || 0) > 4_000_000) return new Response("Too large", { status: 413 });
  if (!(request.headers.get("content-type") || "").includes("application/json")) return new Response("JSON only", { status: 415 });
  const r = await fetch(base + "/chat/completions", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: request.body, duplex: "half" });
  return new Response(r.body, { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json", "cache-control": "no-store" } });
}
