// A quick map of the project (files and their main definitions) built without the model, plus
// project notes Cobalt saved earlier. Both go into the instructions so it starts each task knowing
// where things are instead of spending steps exploring.
import { existsSync, readdirSync, readFileSync, statSync, appendFileSync, mkdirSync } from "node:fs";
import { extname, join, relative } from "node:path";

const SKIP = new Set([".git", "node_modules", "dist", "build", ".next", ".turbo", ".cache", "coverage", "__pycache__", ".venv", "venv", "target", ".cobalt", ".cobalt-scratch", "vendor", ".idea", ".vscode"]);
const CODE = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".py", ".go", ".rs", ".java", ".kt", ".rb", ".php", ".cs", ".swift", ".c", ".h", ".cpp", ".vue", ".svelte"]);

const PATTERNS: [RegExp, RegExp[]][] = [
  [/\.(m|c)?[jt]sx?$|\.vue$|\.svelte$/, [/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm, /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm, /^class\s+([A-Za-z_$][\w$]*)/gm, /^module\.exports\s*=\s*\{?\s*([\w$, ]+)/gm]],
  [/\.py$/, [/^(?:async\s+)?def\s+([A-Za-z_]\w*)/gm, /^class\s+([A-Za-z_]\w*)/gm]],
  [/\.go$/, [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm, /^type\s+([A-Za-z_]\w*)/gm]],
  [/\.rs$/, [/^\s*pub\s+(?:async\s+)?(?:fn|struct|enum|trait)\s+([A-Za-z_]\w*)/gm]],
  [/\.(java|kt|cs|swift|php|rb)$/, [/^\s*(?:public\s+|export\s+)?(?:abstract\s+|final\s+|data\s+)?(?:class|interface|enum|struct|object|def|func|fun|function)\s+([A-Za-z_]\w*)/gm]],
];

function symbols(file: string, text: string): string[] {
  const found = new Set<string>();
  for (const [ext, res] of PATTERNS) {
    if (!ext.test(file)) continue;
    for (const re of res) for (const m of text.matchAll(re)) for (const name of m[1].split(",")) if (name.trim()) found.add(name.trim());
  }
  return [...found].slice(0, 12);
}

export function repoMap(root: string, budget = 6000): string {
  const lines: string[] = [];
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (files.length > 600 || depth > 8) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") && e.name !== ".github") continue;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(join(dir, e.name), depth + 1);
      } else if (e.isFile()) files.push(join(dir, e.name));
    }
  };
  walk(root, 0);
  if (!files.length) return "The project folder is empty.";
  for (const f of files) {
    const rel = relative(root, f);
    let detail = "";
    if (CODE.has(extname(f))) {
      try {
        if (statSync(f).size < 300_000) {
          const syms = symbols(f, readFileSync(f, "utf8"));
          if (syms.length) detail = ": " + syms.join(", ");
        }
      } catch {
        /* unreadable: list it anyway */
      }
    }
    lines.push(rel + detail);
  }
  // package.json scripts tell it how to run, test and build.
  const pkg = join(root, "package.json");
  let head = "";
  if (existsSync(pkg)) {
    try {
      const j = JSON.parse(readFileSync(pkg, "utf8"));
      const scripts = Object.entries(j.scripts ?? {}).map(([k, v]) => `  npm run ${k}: ${v}`).slice(0, 12);
      if (scripts.length) head = "package.json scripts:\n" + scripts.join("\n") + "\n";
    } catch {
      /* ignore */
    }
  }
  let out = head + `Files (${files.length}${files.length > 600 ? "+" : ""}):\n`;
  for (const l of lines) {
    if (out.length + l.length > budget) {
      out += `… and ${lines.length - lines.indexOf(l)} more (use list_files)\n`;
      break;
    }
    out += l + "\n";
  }
  return out.trim();
}

// ---------- project memory: .cobalt/memory.md ----------
export function memoryFile(root: string) {
  return join(root, ".cobalt", "memory.md");
}

export function readMemory(root: string, budget = 3000): string {
  const f = memoryFile(root);
  if (!existsSync(f)) return "";
  const lines = readFileSync(f, "utf8").split("\n").filter((l) => l.startsWith("- "));
  let out = "";
  for (const l of lines.reverse()) {
    // newest first, within budget
    if (out.length + l.length > budget) break;
    out = l + "\n" + out;
  }
  return out.trim();
}

export function remember(root: string, note: string) {
  const clean = note.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!clean) return false;
  if (readMemory(root, 100_000).includes(clean)) return true;
  mkdirSync(join(root, ".cobalt"), { recursive: true });
  const f = memoryFile(root);
  if (!existsSync(f)) appendFileSync(f, "# Cobalt's notes about this project\n\nThings learned while working here. Edit or delete freely.\n\n");
  appendFileSync(f, `- ${clean}\n`);
  return true;
}
