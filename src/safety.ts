// Decides whether a shell command may run.
//   "block": never (dangerous anywhere).
//   "ask":   only with a person's yes (interactive mode); skipped in continuous mode.
//   "auto":  fine to run without asking (ordinary dev commands inside the project).

export type Verdict = { level: "auto" | "ask" | "block"; reason?: string };

const BLOCK: [RegExp, string][] = [
  [/\bsudo\b|\bdoas\b/, "runs as administrator"],
  [/\brm\s+(-\w*\s+)*(\/|~|\$HOME|\.\.)(\s|\/|$)/, "deletes outside the project"],
  [/\brm\s+(-\w+\s+)*-\w*[rR]\w*\s+(-\w+\s+)*(\/(?!tmp\/)|~|\$HOME)/, "deletes folders outside the project"],
  [/\brm\s+-\w*r\w*\s+(-\w+\s+)*\*?\s*$/, "deletes everything"],
  [/\b(mkfs|diskutil|fdisk|shutdown|reboot|halt|launchctl|systemctl|csrutil|nvram)\b/, "changes the system"],
  [/\bdd\s+if=/, "raw disk write"],
  [/:\(\)\s*\{/, "fork bomb"],
  [/\b(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b/, "runs code straight from the internet"],
  [/\bgit\s+push\b/, "pushes to a remote"],
  [/\b(npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b/, "publishes a package"],
  [/\b(wrangler|vercel|netlify|firebase|fly|heroku)\s+(deploy|publish|pages)\b/, "deploys"],
  [/\bchmod\s+-R\s+777\b/, "opens every permission"],
  [/(^|[\s;&|])(cat|less|more|head|tail|cp|scp|base64)\s+[^\n]*(\.env\b|\.pem\b|id_rsa|id_ed25519|\.ssh\/|\.aws\/|\.ai-keys)/, "reads secrets"],
  [/\b(security\s+find-|keychain)/, "reads the keychain"],
  [/>\s*\/(etc|System|Library|usr|bin|sbin)\//, "writes to system folders"],
  [/\bkillall\b|\bpkill\s+-9\b/, "kills programs it didn't start"],
];

// Commands a continuous run may use on its own. Anything else waits for a person.
const AUTO_PROGRAMS = new Set([
  "ls", "cat", "head", "tail", "wc", "grep", "rg", "find", "sort", "uniq", "diff", "echo", "printf", "pwd", "true", "false", "test", "[",
  "mkdir", "touch", "cp", "mv", "rm", "sed", "awk", "tr", "cut", "xargs", "basename", "dirname", "date", "sleep", "jq", "tee",
  "node", "npm", "npx", "pnpm", "yarn", "bun", "deno", "tsc", "tsx", "vitest", "jest", "eslint", "prettier", "biome",
  "python", "python3", "pip", "pip3", "pytest", "ruff", "black", "mypy", "uv",
  "go", "cargo", "rustc", "gcc", "g++", "clang", "make", "cmake", "java", "javac", "mvn", "gradle", "dotnet", "ruby", "bundle", "php", "composer",
  "git", "cd", "which", "ps", "lsof", "curl", "file", "stat", "du", "env"
]);
// git subcommands that only read or make local commits.
const GIT_AUTO = new Set(["status", "diff", "log", "show", "add", "commit", "branch", "checkout", "switch", "init", "rev-parse", "ls-files", "stash", "restore", "mv", "rm"]);

/** Splits on ;, &&, ||, | and newlines, ignoring quoted text. */
export function segments(cmd: string): string[] {
  const out: string[] = [];
  let cur = "", q: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      cur += c;
      if (c === q) q = null;
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      cur += c;
      continue;
    }
    // 2>&1, >&2 and &> are redirections, not "run in the background".
    if (c === "&" && (cmd[i - 1] === ">" || cmd[i - 1] === "<" || cmd[i + 1] === ">")) {
      cur += c;
      continue;
    }
    if (c === ";" || c === "\n" || c === "|" || c === "&") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      if ((c === "|" || c === "&") && cmd[i + 1] === c) i++;
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function judge(cmd: string, root?: string): Verdict {
  // Models often write full paths to files inside the project; treat those as the relative paths they are.
  if (root) cmd = cmd.split(root + "/").join("./").split(root).join(".");
  for (const [re, why] of BLOCK) if (re.test(cmd)) return { level: "block", reason: why };
  if (/`|\$\(/.test(cmd)) return { level: "ask", reason: "uses command substitution" };
  for (const seg of segments(cmd)) {
    const words = seg.replace(/^(\w+=\S*\s+)+/, "").split(/\s+/); // skip FOO=bar prefixes
    const prog = (words[0] ?? "").replace(/^.*\//, "");
    if (!AUTO_PROGRAMS.has(prog)) return { level: "ask", reason: `"${prog}" isn't on the safe list` };
    if (prog === "git") {
      const sub = words.find((w, i) => i > 0 && !w.startsWith("-")) ?? "";
      if (!GIT_AUTO.has(sub)) return { level: "ask", reason: `git ${sub}` };
      if (/\breset\s+--hard|\bclean\s+-\w*f|checkout\s+--\s+\.|restore\s+\./.test(seg)) return { level: "ask", reason: "throws away changes" };
    }
    if (prog === "curl" && !words.slice(1).every((w) => w.startsWith("-") || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(w.replace(/^["']|["']$/g, "")) || !/^https?:|\./.test(w))) {
      return { level: "ask", reason: "curl to an address that isn't this computer" };
    }
    if (prog === "curl" && /\s-(o|O|T|d|F)\b|--(output|upload-file|data|form)/.test(seg)) return { level: "ask", reason: "curl that saves or sends data" };
    if (prog === "cd" && words.slice(1).some((w) => /^(\/|~|-$)|(^|\/)\.\.(\/|$)/.test(w))) return { level: "ask", reason: "changes to a folder outside the project" };
    if ((prog === "rm" || prog === "mv" || prog === "cp") && words.some((w) => /^(\/|~)/.test(w) && !w.startsWith("/tmp/"))) {
      return { level: "ask", reason: "touches a path outside the project" };
    }
  }
  return { level: "auto" };
}
