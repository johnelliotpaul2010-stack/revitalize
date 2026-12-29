// On macOS every command Cobalt runs goes through the system sandbox (sandbox-exec). Even a script
// (python, node) can then only write inside the project and temp/cache folders, can't read keys or
// passwords, and can't stop programs it didn't start. Set COBALT_SANDBOX=0 to turn it off.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SBX = "/usr/bin/sandbox-exec";
const q = (p: string) => JSON.stringify(p); // sandbox profiles take double-quoted strings

export function sandboxAvailable() {
  return process.platform === "darwin" && existsSync(SBX) && process.env.COBALT_SANDBOX !== "0";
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

/** The program and arguments that run `cmd` in the project, sandboxed when possible. */
export function shellCommand(cmd: string, root: string): [string, string[]] {
  return sandboxAvailable() ? [SBX, ["-p", profile(root), "/bin/sh", "-c", cmd]] : ["/bin/sh", ["-c", cmd]];
}
