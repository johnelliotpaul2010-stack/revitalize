// Before a new goal: ask what's unclear (if someone is there to answer), then write a short spec
// (.cobalt/spec.md) that the planner and every task follow. Two quick model calls, no tools.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LLM } from "./llm.ts";
import { repoMap } from "./repomap.ts";
import type { Workspace } from "./tools.ts";

export type Asker = (question: string) => Promise<string>;

export function specFile(root: string) {
  return join(root, ".cobalt", "spec.md");
}

/** The saved spec, if it was written for this goal. */
export function readSpec(root: string, goal: string): string {
  const f = specFile(root);
  if (!existsSync(f)) return "";
  const text = readFileSync(f, "utf8");
  return text.includes(`Goal: ${goal}\n`) ? text : "";
}

function json(text: string): { questions?: unknown; assumptions?: unknown } {
  const m = text.match(/\{[\s\S]*\}/);
  try {
    return m ? JSON.parse(m[0]) : {};
  } catch {
    return {};
  }
}
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : []);

export async function writeSpec(ws: Workspace, llm: LLM, goal: string, o: { ask?: Asker; signal?: AbortSignal; say?: (m: string) => void }): Promise<string> {
  const map = repoMap(ws.root, 3000);
  const r1 = await llm.chat(
    [
      { role: "system", content: "You turn a software goal into a clear plan. Answer with JSON only." },
      {
        role: "user",
        content: `Goal: ${goal}\n\nThe project now:\n${map}\n\nWhat is unclear AND would change what gets built? Ask at most 3 short questions, only where a wrong guess would waste real work (not style details). If it's clear enough, ask none. Also list the sensible assumptions you'll make.\nJSON: {"questions": ["..."], "assumptions": ["..."]}`,
      },
    ],
    [],
    o.signal,
  );
  const first = json(r1.text);
  const questions = strings(first.questions).slice(0, 3);
  const answers: string[] = [];
  if (o.ask && questions.length) {
    o.say?.(`A few questions before starting (${questions.length}):`);
    for (const q of questions) {
      const a = (await o.ask(q)).trim();
      answers.push(`- Q: ${q}\n  A: ${a || "(no answer: use your best judgment)"}`);
    }
  }
  const assumptions = strings(first.assumptions).slice(0, 8);
  const r2 = await llm.chat(
    [
      { role: "system", content: "You write short, concrete software specs in Markdown. No code." },
      {
        role: "user",
        content: `Goal: ${goal}\n\nThe project now:\n${map}\n\n${answers.length ? `The owner answered:\n${answers.join("\n")}\n\n` : ""}${!o.ask && questions.length ? `Nobody is around to ask, so decide these yourself and say what you chose:\n${questions.map((q) => "- " + q).join("\n")}\n\n` : ""}Assumptions so far:\n${assumptions.map((a) => "- " + a).join("\n") || "- (none)"}\n\nWrite the spec with these sections, briefly:\n## What it is\n## Features\n## Done means (checks a tester can actually run or click through)\n## Technical choices (fit the existing project)\n## Not included`,
      },
    ],
    [],
    o.signal,
  );
  const body = r2.text.replace(/^```(?:markdown)?\n?|```\s*$/g, "").trim();
  const spec = `# Spec\n\nGoal: ${goal}\n\n${answers.length ? `## Questions answered\n${answers.join("\n")}\n\n` : ""}${body}\n`;
  writeFileSync(specFile(ws.root), spec);
  return spec;
}
