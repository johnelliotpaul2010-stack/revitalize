// Don't take "done" on trust: find the project's own test command and run it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clip, runShell, type Workspace } from "./tools.ts";

/** Best guess at how this project runs its tests, or null if it has none yet. */
export function testCommand(root: string): string | null {
  const has = (f: string) => existsSync(join(root, f));
  if (has("package.json")) {
    try {
      const t = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))?.scripts?.test;
      if (typeof t === "string" && t.trim() && !/no test specified/.test(t)) return "npm test --silent";
    } catch {
      /* broken package.json: the tests below still apply */
    }
  }
  if (has("Cargo.toml")) return "cargo test -q";
  if (has("go.mod")) return "go test ./...";
  if (has("pytest.ini") || has("pyproject.toml") || has("tests") || hasMatch(root, /^test_.*\.py$|_test\.py$/)) {
    if (hasMatch(root, /\.py$/) || has("tests")) return "python3 -m pytest -q";
  }
  if (hasMatch(root, /\.test\.(m?js|ts)$/) || hasMatch(join(root, "test"), /\.(m?js|ts)$/)) return "node --test";
  return null;
}

function hasMatch(dir: string, re: RegExp) {
  try {
    return readdirSync(dir).some((f) => re.test(f));
  } catch {
    return false;
  }
}

export type Check = { cmd: string | null; ok: boolean; output: string };

export async function runChecks(ws: Workspace, signal?: AbortSignal): Promise<Check> {
  const cmd = testCommand(ws.root);
  if (!cmd) return { cmd: null, ok: true, output: "No tests in this project yet." };
  const r = await runShell(cmd, ws.root, 300, signal);
  return { cmd, ok: !r.timedOut && r.code === 0, output: (r.timedOut ? "Tests timed out after 300s.\n" : "") + clip(r.out.trim(), 6000) };
}
