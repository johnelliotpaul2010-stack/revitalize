// Lets the browser install Omega as an app. Everything still comes live from Omega on this computer;
// if Omega isn't running, show how to start it instead of a browser error page.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(
    fetch(e.request).catch(
      () =>
        new Response(
          '<!doctype html><meta name="viewport" content="width=device-width"><body style="font:15px system-ui;display:grid;place-items:center;height:90vh;margin:0;color:#555"><div style="text-align:center"><h2 style="color:#5b5ef0">Omega isn\'t running</h2><p>Start it in the Terminal with <code>omega</code>, or turn on <code>omega autostart on</code> so it starts when you log in.</p><button onclick="location.reload()" style="font:inherit;padding:8px 16px;border-radius:8px;border:1px solid #ccc;background:#fff;cursor:pointer">Try again</button></div></body>',
          { headers: { "content-type": "text/html; charset=utf-8" } },
        ),
    ),
  );
});
