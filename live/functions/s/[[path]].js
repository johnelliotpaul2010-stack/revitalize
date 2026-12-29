// Serves published projects at /s/<id>/<file>, walled off with a CSP sandbox (no access to Omega).
const TYPES = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json", svg: "image/svg+xml", txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8" };
export async function onRequestGet({ params, env, request }) {
  const parts = Array.isArray(params.path) ? params.path : [params.path];
  const [id, ...rest] = parts;
  if (!/^[a-f0-9]{12}$/.test(id || "") || !env.DB) return new Response("Not found", { status: 404 });
  if (!rest.length && !new URL(request.url).pathname.endsWith("/")) return Response.redirect(new URL(`/s/${id}/`, request.url), 301);
  const row = await env.DB.prepare("SELECT files FROM sites WHERE id = ?").bind(id).first().catch(() => null);
  if (!row) return new Response("This page isn't published (any more).", { status: 404, headers: { "content-type": "text/plain" } });
  const files = JSON.parse(row.files);
  let name = rest.filter(Boolean).join("/") || "index.html";
  if (!(name in files) && (name + "/index.html") in files) name += "/index.html";
  if (!(name in files)) return new Response("Not found", { status: 404 });
  return new Response(files[name], {
    headers: {
      "content-type": TYPES[name.split(".").pop().toLowerCase()] || "text/plain; charset=utf-8",
      "content-security-policy": "sandbox allow-scripts allow-forms allow-popups allow-modals",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "public, max-age=60",
    },
  });
}
