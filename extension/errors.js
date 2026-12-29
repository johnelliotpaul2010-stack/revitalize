// On your local sites only: remember JavaScript errors, so Omega can see what broke when it tests a page.
window.__omegaErrors = [];
const keep = (msg) => {
  if (window.__omegaErrors.length < 30) window.__omegaErrors.push(String(msg).slice(0, 300));
};
window.addEventListener("error", (e) => keep(e.message ? `${e.message} (${(e.filename || "").split("/").pop()}:${e.lineno})` : "A resource failed to load: " + (e.target && (e.target.src || e.target.href) || "unknown")), true);
window.addEventListener("unhandledrejection", (e) => keep("Unhandled promise rejection: " + (e.reason && e.reason.message || e.reason)));
