// Code review: look at a change (unsaved work, a branch, a commit or a GitHub pull request) for real
// bugs. Every finding must quote the exact line it's about; findings whose quote isn't in the change
// or the file are dropped, so made-up problems don't reach you.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { newSession, runTurn, type AgentEvents } from "./agent.ts";
import type { LLM } from "./llm.ts";
import { READ_ONLY, TOOL_SPECS, type Workspace } from "./tools.ts";
import type { ToolSpec } from "./llm.ts";

export type Finding = { file: string; line?: number; severity: "bug" | "security" | "risk"; problem: string; fix?: string; quote: string };

export const REPORT_SPEC: ToolSpec = {
  name: "report_findings",
  description: "Report the review's findings (an empty list if nothing is wrong). Call once, at the end.",
  parameters: {
    type: "object",
    properties: {
      findings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            file: { type: "string" },
            line: { type: "number" },
            severity: { type: "string", enum: ["bug", "security", "risk"] },
            problem: { type: "string", description: "What goes wrong, with a concrete input or situation" },
            fix: { type: "string" },
            quote: { type: "string", description: "The exact code line the problem is on, copied character for character" },
          },
          required: ["file", "severity", "problem", "quote"],
        },
      },
    },
    required: ["findings"],
  },
};

function run(prog: string, args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => execFile(prog, args, { cwd, timeout: 60_000, maxBuffer: 32 << 20 }, (e, out, err) => resolve({ code: e ? 1 : 0, out: e ? `${out}${err}` : out })));
}

/** What to review: a PR number, a branch/commit, or (default) unsaved work, else this branch, else the last commit. */
export async function getChange(root: string, target?: string): Promise<{ title: string; diff: string; pr?: number }> {
  if (target && /^#?\d+$/.test(target)) {
    const n = Number(target.replace("#", ""));
    const [d, v] = await Promise.all([run("gh", ["pr", "diff", String(n)], root), run("gh", ["pr", "view", String(n), "--json", "title,body"], root)]);
    if (d.code) throw new Error(`Couldn't get pull request #${n}: ${d.out.slice(0, 200)}`);
    let info = "";
    try {
      const j = JSON.parse(v.out);
      info = `${j.title}\n${(j.body ?? "").slice(0, 1500)}`;
    } catch {
      /* title is optional */
    }
    return { title: `pull request #${n}: ${info}`, diff: d.out, pr: n };
  }
  const git = (...a: string[]) => run("git", a, root);
  if ((await git("rev-parse", "--is-inside-work-tree")).code) throw new Error("This folder isn't a git repository, so there's no change to review.");
  if (target) {
    const base = (await git("merge-base", "HEAD", target)).out.trim();
    const d = base && base !== (await git("rev-parse", target)).out.trim() ? await git("diff", `${base}...${target}`) : await git("show", "--format=%s%n", target);
    if (d.code) throw new Error(`Unknown branch or commit: ${target}`);
    return { title: target, diff: d.out };
  }
  const unsaved = (await git("diff", "HEAD")).out;
  const untracked = (await git("ls-files", "--others", "--exclude-standard")).out.trim().split("\n").filter((f) => f && !f.startsWith(".cobalt/"));
  if (unsaved.trim() || untracked.length) {
    let diff = unsaved;
    for (const f of untracked.slice(0, 30)) diff += (await git("diff", "--no-index", "--", "/dev/null", f)).out;
    return { title: "unsaved changes", diff };
  }
  for (const main of ["origin/HEAD", "origin/main", "main", "origin/master", "master"]) {
    const base = (await git("merge-base", "HEAD", main)).out.trim();
    if (base && base !== (await git("rev-parse", "HEAD")).out.trim()) return { title: `this branch vs ${main}`, diff: (await git("diff", `${base}...HEAD`)).out };
  }
  return { title: "the last commit", diff: (await git("show", "--format=%s%n", "HEAD")).out };
}

const norm = (s: string) => s.replace(/^[+\- ]/, "").replace(/\s+/g, " ").trim();

/** Keep only findings whose quoted line really is in the change or in the named file. */
export function verifyFindings(findings: Finding[], diff: string, root: string): { kept: Finding[]; dropped: number } {
  const diffLines = new Set(diff.split("\n").map(norm).filter(Boolean));
  const kept = findings.filter((f) => {
    const q = norm(f.quote ?? "");
    if (q.length < 3) return false;
    if ([...diffLines].some((l) => l.includes(q))) return true;
    const p = join(root, f.file ?? "");
    try {
      return p.startsWith(root) && existsSync(p) && readFileSync(p, "utf8").split("\n").some((l) => norm(l).includes(q));
    } catch {
      return false;
    }
  });
  return { kept, dropped: findings.length - kept.length };
}

export async function review(ws: Workspace, llm: LLM, o: { target?: string; signal?: AbortSignal; events?: AgentEvents }) {
  const change = await getChange(ws.root, o.target);
  if (!change.diff.trim()) return { title: change.title, findings: [] as Finding[], dropped: 0, pr: change.pr, empty: true };
  const diff = change.diff.length > 80_000 ? change.diff.slice(0, 80_000) + "\n… (diff cut here; read the files for the rest)" : change.diff;
  const s = newSession(ws, llm, async () => false, false);
  const r = await runTurn(
    s,
    `Review ${change.title}.

Find real problems this change introduces: wrong results, crashes, broken existing behaviour, missed edge
cases that will actually happen, security holes (injection, leaked secrets, missing checks), data loss,
race conditions. NOT style, naming, formatting or "could be cleaner" suggestions.

Work like this: read the diff; for anything suspicious, read the surrounding code or callers with the
read-only tools to confirm it's really a problem (many suspicions turn out fine; drop those). For each
real problem give a concrete situation where it goes wrong, and quote the exact line it's on.
${change.pr ? "This is a pull request: files on disk may be a different version, so trust the diff.\n" : ""}
Finish by calling report_findings once (an empty list is a fine answer).

DIFF:
${diff}`,
    o.events ?? {},
    { maxSteps: 25, signal: o.signal, tools: [...TOOL_SPECS.filter((t) => READ_ONLY.has(t.name)), REPORT_SPEC] },
  );
  const raw = Array.isArray(r.data) ? (r.data as Finding[]) : [];
  const { kept, dropped } = verifyFindings(raw, change.diff, ws.root);
  const order = { security: 0, bug: 1, risk: 2 };
  kept.sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3));
  return { title: change.title, findings: kept, dropped, pr: change.pr, empty: false, status: r.status };
}

export function formatFindings(findings: Finding[]): string {
  if (!findings.length) return "No problems found.";
  return findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.file}${f.line ? ":" + f.line : ""}\n   ${f.problem}\n   > ${norm(f.quote)}${f.fix ? `\n   Fix: ${f.fix}` : ""}`).join("\n\n");
}

/** Post the findings on the pull request as one review comment (only when asked with --comment). */
export async function commentOnPr(root: string, pr: number, findings: Finding[]) {
  const body = `**Cobalt review**\n\n${findings.length ? findings.map((f) => `- **${f.severity}** \`${f.file}${f.line ? ":" + f.line : ""}\`: ${f.problem}${f.fix ? `\n  Fix: ${f.fix}` : ""}`).join("\n") : "No problems found."}`;
  const r = await run("gh", ["pr", "review", String(pr), "--comment", "--body", body], root);
  if (r.code) throw new Error(r.out.slice(0, 300));
}
