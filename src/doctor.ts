import { sandboxed } from "./sandbox.ts";
import { activeProviders, providerKey, PROVIDERS } from "./providers.ts";

const MIN_NODE = 23;

export function checkNodeVersion(): string {
  const v = process.version;
  const major = Number(v.replace("v", "").split(".")[0]);
  if (major >= MIN_NODE) {
    return `✓ Node.js ${v} (>= ${MIN_NODE})`;
  }
  return `✗ Node.js ${v} (need ${MIN_NODE}+); install from https://nodejs.org`;
}

export function checkOS(): string {
  const os = process.platform;
  // Omega runs commands with sh on macOS and Linux, and cmd.exe on Windows (see shellCommand in sandbox.ts).
  const shell = os === "win32" ? "cmd.exe" : "sh";
  return `✓ OS: ${os} (shell: ${shell})`;
}

export function checkSandbox(): string {
  if (sandboxed()) {
    return "✓ Sandbox is active (commands are confined)";
  }
  if (process.env.OMEGA_SANDBOX === "0") {
    return "✗ Sandbox is off because OMEGA_SANDBOX=0 is set";
  }
  const os = process.platform;
  if (os === "linux") {
    return "✗ Sandbox is not active; on Linux install bubblewrap (e.g. sudo apt install bubblewrap)";
  }
  if (os === "win32") {
    return "✗ Sandbox is not active; on Windows there's no sandbox, so Omega asks before unusual commands";
  }
  return "✗ Sandbox is not active; consider enabling it for security";
}

export function checkProviders(): string {
  const active = activeProviders();
  if (active.length > 0) {
    const names = active.map((p) => p.name).join(", ");
    return `✓ AI provider keys present: ${names}`;
  }
  return "✗ No AI provider keys found; run 'omega keys' to add keys";
}

export async function checkNVIDIA(offline = false): Promise<string> {
  if (offline) {
    return "⊘ NVIDIA check skipped (--offline)";
  }
  const key = providerKey(PROVIDERS[0]);
  if (!key) {
    return "✗ No NVIDIA key set; run 'omega keys add nvidia' or get a free key at https://build.nvidia.com";
  }
  // Ask the models endpoint whether the key works; only HTTP 200 counts as success.
  const url = PROVIDERS[0].baseUrl + "/models";
  try {
    const r = await fetch(url, { headers: { authorization: "Bearer " + key }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 200) return "✓ NVIDIA key works";
    if (r.status === 401 || r.status === 403) return "✗ NVIDIA key is wrong or expired; run 'omega keys add nvidia' to set a new one";
    return `✗ NVIDIA service returned HTTP ${r.status}`;
  } catch {
    return "✗ NVIDIA service did not respond within 10s; check your connection";
  }
}