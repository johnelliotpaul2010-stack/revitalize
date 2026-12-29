// Instant syntax check after every write or edit, so a broken file is caught at once rather than
// several steps later. JS and <script> blocks in HTML are parsed by node (never run), TypeScript by
// node's type stripper, JSON by JSON.parse, Python by python3's own parser. JSX isn't checked.
// Returns "" when fine.
import { execFile } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { extname } from "node:path";

function run(prog: string, args: string[], input: string): Promise<string> {
  return new Promise((resolve) => {
    const p = execFile(prog, args, { timeout: 10_000 }, (_e, out, err) => resolve(`${out ?? ""}${err ?? ""}`));
    p.stdin?.end(input);
  });
}

/** JavaScript, checked by node itself (parses only, never runs the code). */
async function checkJs(code: string, module: boolean): Promise<string> {
  const out = await run(process.execPath, ["--check", `--input-type=${module ? "module" : "commonjs"}`, "-"], code);
  const m = out.match(/\[stdin\]:(\d+)[\s\S]*?\n(\w*Error: [^\n]+)/);
  return m ? `line ${m[1]}: ${m[2]}` : "";
}

/** TypeScript: node's built-in type stripper parses it; then the plain JS is checked too. */
async function checkTs(code: string): Promise<string> {
  const warn = process.emitWarning;
  process.emitWarning = () => {}; // its "experimental" notice would clutter the terminal
  try {
    return await checkJs(stripTypeScriptTypes(code, { mode: "transform" as "strip" }), true);
  } catch (e) {
    return (e as Error).message.split("\n")[0].slice(0, 300);
  } finally {
    process.emitWarning = warn;
  }
}

const looksModule = (code: string) => /^\s*(import\s|import\(|export\s)/m.test(code);

export async function syntaxError(path: string, text: string): Promise<string> {
  const ext = extname(path).toLowerCase();
  try {
    if ([".ts", ".mts", ".cts"].includes(ext)) return await checkTs(text);
    if (ext === ".mjs" || ext === ".cjs" || ext === ".js") return await checkJs(text, ext === ".mjs" || (ext === ".js" && looksModule(text)));
    if (ext === ".json") {
      if (/tsconfig|jsconfig|\.vscode/.test(path)) return ""; // these allow comments
      JSON.parse(text);
      return "";
    }
    if (ext === ".html" || ext === ".htm") {
      const lineOf = (i: number) => text.slice(0, i).split("\n").length;
      for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/\bsrc=|type=["']?(?!module|text\/javascript)[\w/+-]+/i.test(m[1]) || !m[2].trim()) continue;
        const err = await checkJs(m[2], /type=["']?module/i.test(m[1]));
        if (err) return `in the <script> starting on line ${lineOf(m.index!)} (${err})`;
      }
      return "";
    }
    if (ext === ".py") {
      return await new Promise((resolve) => {
        const p = execFile(process.platform === "win32" ? "python" : "python3", ["-I", "-c", "import ast,sys\ntry: ast.parse(sys.stdin.read())\nexcept SyntaxError as e: print(f'line {e.lineno}: {e.msg}')"], { timeout: 10_000 }, (_e, out) => resolve((out ?? "").trim()));
        p.stdin?.end(text);
      });
    }
  } catch (e) {
    return (e as Error).message.slice(0, 300);
  }
  return "";
}
