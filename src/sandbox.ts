import { spawnSync } from "node:child_process";
// On macOS every command Omega runs goes through the system sandbox (sandbox-exec). Even a script
// (python, node) can then only write inside the project and temp/cache folders, can't read keys or
// passwords, and can't stop programs it didn't start. Set OMEGA_SANDBOX=0 to turn it off.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SBX = "/usr/bin/sandbox-exec";
const q = (p: string) => JSON.stringify(p); // sandbox profiles take double-quoted strings

let usable: boolean | undefined;
export function sandboxAvailable() {
  if (!(process.platform === "darwin" && existsSync(SBX) && process.env.OMEGA_SANDBOX !== "0")) return false;
  // Inside a sandbox already (e.g. Omega running its own tests), macOS refuses a second one;
  // the outer sandbox still confines everything, so commands run inside it as they are.
  usable ??= spawnSync(SBX, ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;
  return usable;
}

export function profile(root: string) {
  const h = homedir();
  const writable = [root, "/private/tmp", "/private/var/folders", ...[".npm", ".cache", "Library/Caches", ".yarn", ".pnpm-store", "Library/pnpm", ".cargo/registry", "go/pkg/mod", ".gradle", ".m2", ".bun/install/cache", ".deno"].map((p) => join(h, p))];
  const secret = [".ssh", ".ai-keys", ".aws", ".gnupg", ".config/gh", ".config/gcloud", ".docker", ".git-credentials", ".netrc", ".opening-keys-backup", "Library/Keychains", "Library/Cookies", "Library/Mail", "Library/Messages", "Library/Safari", "Library/Application Support/Google/Chrome", "Library/Application Support/Firefox"].map((p) => join(h, p));
  return `(version 1)
(allow default)
(deny file-write*)
(allow file-write* ${writable.map((p) => `(subpath ${q(p)})`).join(" ")} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/") (regex #"^/dev/ttys"))
(deny file-read* ${secret.map((p) => `(subpath ${q(p)})`).join(" ")})
(deny signal)
(allow signal (target self))
(allow signal (target children))`;
}

const WIN = process.platform === "win32";
let bwrap: string | null | undefined;
/** Linux: bubblewrap, if installed, gives the same protection as the macOS sandbox. */
export function linuxSandbox(): string | null {
  if (process.platform !== "linux" || process.env.OMEGA_SANDBOX === "0") return null;
  if (bwrap === undefined) {
    bwrap = ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"].find((p) => existsSync(p)) ?? null;
    // Some systems forbid the namespaces bubblewrap needs, and nesting fails; check once.
    if (bwrap && spawnSync(bwrap, ["--ro-bind", "/", "/", "--dev", "/dev", "--unshare-pid", "/bin/true"]).status !== 0) bwrap = null;
  }
  return bwrap;
}

function bwrapArgs(root: string): string[] {
  const h = homedir();
  const writable = [root, "/tmp", ...[".npm", ".cache", ".yarn", ".pnpm-store", ".local/share/pnpm", ".cargo/registry", "go/pkg/mod", ".gradle", ".m2", ".bun/install/cache", ".deno"].map((p) => join(h, p))].filter((p) => existsSync(p));
  const secret = [".ssh", ".ai-keys", ".aws", ".gnupg", ".config/gh", ".config/gcloud", ".docker", ".omega", ".mozilla", ".config/google-chrome", ".config/chromium"].map((p) => join(h, p)).filter((p) => existsSync(p));
  const files = [".git-credentials", ".netrc"].map((p) => join(h, p)).filter((p) => existsSync(p));
  return [
    "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc",
    ...writable.flatMap((p) => ["--bind", p, p]),
    ...secret.flatMap((p) => ["--tmpfs", p]),
    ...files.flatMap((p) => ["--ro-bind", "/dev/null", p]),
    "--unshare-pid", "--die-with-parent", "--chdir", root,
  ];
}

/** Whether commands run inside a protective sandbox on this computer. */
export function sandboxed() {
  return sandboxAvailable() || !!linuxSandbox();
}

/** The program, arguments and spawn options that run `cmd` in the project, sandboxed when possible. */
export function shellCommand(cmd: string, root: string): [string, string[], { windowsVerbatimArguments?: boolean; shell?: boolean }] {
  if (WIN) return [process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${cmd}"`], { windowsVerbatimArguments: true }];
  if (sandboxAvailable()) return [SBX, ["-p", profile(root), "/bin/sh", "-c", cmd], {}];
  const bw = linuxSandbox();
  if (bw) return [bw, [...bwrapArgs(root), "/bin/sh", "-c", cmd], {}];
  return ["/bin/sh", ["-c", cmd], {}];
}

/** Stops a command and everything it started. */
export function killTree(pid: number | undefined, hard = true) {
  if (!pid) return;
  try {
    if (WIN) spawnSync("taskkill", ["/pid", String(pid), "/T", ...(hard ? ["/F"] : [])], { stdio: "ignore" });
    else process.kill(-pid, hard ? "SIGKILL" : "SIGTERM");
  } catch {
    /* already gone */
  }
}

/** Whether to start commands in their own process group (not on Windows, where it opens a window). */
export const DETACH = !WIN;
