// Continuous mode: keep working toward a goal on its own.
//   plan tasks → do one → check it → commit it locally → next … → plan more → until the goal is met.
// State lives in .cobalt/ inside the project, so a run can be stopped and picked up later.
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { newSession, runTurn, type AgentEvents } from "./agent.ts";
import type { LLM } from "./llm.ts";
import { plannerPrompt } from "./prompt.ts";
import { readSpec, writeSpec, type Asker } from "./spec.ts";
import { ADD_TASKS_SPEC, READ_ONLY, runShell, TOOL_SPECS, type Workspace } from "./tools.ts";
import { runChecks } from "./verify.ts";
import type { Bridge } from "./browser.ts";

export type Task = { text: string; state: " " | "x" | "!"; note?: string };
export type LoopOptions = { goal?: string; maxTasks?: number; hours?: number; signal?: AbortSignal; events?: AgentEvents & { status?: (msg: string) => void }; browser?: Bridge; /** Asks the owner a question (web or terminal); without it, Cobalt decides and says so. */ ask?: Asker };

const DIR = ".cobalt";

export function parseTasks(md: string): { goal: string; tasks: Task[] } {
  const goal = /^Goal:\s*(.+)$/m.exec(md)?.[1]?.trim() ?? "";
  const tasks: Task[] = [];
  for (const line of md.split("\n")) {
    const m = /^- \[( |x|!)\] (.+?)(?:  — (.+))?$/.exec(line);
    if (m) tasks.push({ state: m[1] as Task["state"], text: m[2], note: m[3] });
  }
  return { goal, tasks };
}

export function renderTasks(goal: string, tasks: Task[]) {
  return `# Cobalt tasks\n\nGoal: ${goal}\n\n${tasks.map((t) => `- [${t.state}] ${t.text}${t.note ? "  — " + t.note : ""}`).join("\n")}\n\n[x] done · [!] couldn't finish (see note) · [ ] queued\n`;
}

async function git(ws: Workspace, cmd: string) {
  return runShell("git " + cmd, ws.root, 60);
}

export async function runLoop(ws: Workspace, llm: LLM, o: LoopOptions) {
  const say = (m: string) => o.events?.status?.(m);
  const dir = join(ws.root, DIR), file = join(dir, "tasks.md"), log = join(dir, "log.md");
  mkdirSync(dir, { recursive: true });
  const state = existsSync(file) ? parseTasks(readFileSync(file, "utf8")) : { goal: "", tasks: [] as Task[] };
  if (o.goal && o.goal !== state.goal) {
    // A new goal starts a fresh plan; finished work stays in git history.
    state.goal = o.goal;
    state.tasks = [];
  }
  if (!state.goal) throw new Error('No goal yet. Start with: cobalt loop "what you want built"');
  const save = () => writeFileSync(file, renderTasks(state.goal, state.tasks));
  const note = (m: string) => appendFileSync(log, `\n## ${new Date().toLocaleString()}\n${m}\n`);
  save();

  // Each finished task is a local commit, so every step can be reviewed or undone. Never pushed.
  if ((await git(ws, "rev-parse --is-inside-work-tree")).code !== 0) {
    await git(ws, "init -q");
    say("Started a git repository here so every finished task is saved and can be undone.");
  }

  let spec = readSpec(ws.root, state.goal);
  if (!spec) {
    say("Writing a short spec for the goal…");
    try {
      spec = await writeSpec(ws, llm, state.goal, { ask: o.ask, signal: o.signal, say });
      note("Spec written: .cobalt/spec.md");
      say("Spec saved to .cobalt/spec.md.");
    } catch (e) {
      if (o.signal?.aborted) return { finished: 0, tasks: state.tasks };
      say(`Couldn't write a spec (${(e as Error).message.slice(0, 100)}); planning from the goal alone.`);
    }
  }
  const specText = spec ? `\n\nSPEC (follow it):\n${spec.slice(0, 6000)}` : "";

  const deadline = o.hours ? Date.now() + o.hours * 3600_000 : Infinity;
  let finished = 0, emptyPlans = 0;
  while (!o.signal?.aborted) {
    if (Date.now() > deadline) {
      say(`Time limit reached (${o.hours}h).`);
      break;
    }
    if (o.maxTasks && finished >= o.maxTasks) {
      say(`Task limit reached (${o.maxTasks}).`);
      break;
    }
    let next = state.tasks.find((t) => t.state === " ");
    if (!next) {
      say("Planning the next tasks…");
      const planner = newSession(ws, llm, async () => false, true);
      const r = await runTurn(
        planner,
        plannerPrompt(state.goal, state.tasks.filter((t) => t.state === "x").map((t) => t.text).slice(-30), [], state.tasks.filter((t) => t.state === "!").map((t) => `${t.text} (${t.note ?? "unfinished"})`).slice(-10)) + specText,
        o.events,
        { maxSteps: 15, signal: o.signal, tools: [...TOOL_SPECS.filter((t) => READ_ONLY.has(t.name)), ADD_TASKS_SPEC] },
      );
      if (r.status !== "done") {
        say("Planning didn't finish: " + r.summary);
        if (r.status === "stopped") break;
        if (++emptyPlans >= 3) break;
        continue;
      }
      const fresh = (r.tasks ?? []).filter((t) => !state.tasks.some((x) => x.text === t));
      if (!fresh.length) {
        say("The goal looks complete: the planner found nothing left to do.");
        note("Planner: goal complete.");
        break;
      }
      emptyPlans = 0;
      state.tasks.push(...fresh.map((text) => ({ text, state: " " as const })));
      save();
      note("Planned:\n" + fresh.map((t) => "- " + t).join("\n"));
      next = state.tasks.find((t) => t.state === " ")!;
    }

    say(`Task: ${next.text}`);
    const recent = state.tasks.filter((t) => t.state !== " ").slice(-8).map((t) => `- [${t.state}] ${t.text}${t.note ? " (" + t.note + ")" : ""}`).join("\n");
    const worker = newSession(ws, llm, async () => false, true, o.browser);
    let r = await runTurn(
      worker,
      `Overall goal: ${state.goal}\n\nRecent work:\n${recent || "- (none yet)"}\n\nYOUR TASK NOW: ${next.text}\n\nDo only this task, verify it works, then call done.${specText}`,
      o.events,
      { maxSteps: 50, signal: o.signal },
    );
    // "done" is a claim. Check it with the project's own tests, and send it back (twice at most) if they fail.
    for (let round = 0; r.status === "done" && round < 3; round++) {
      const check = await runChecks(ws, o.signal);
      if (check.ok) {
        if (check.cmd) say(`Checked: ${check.cmd} passes.`);
        break;
      }
      if (round === 2) {
        r = { ...r, status: "gave_up", summary: `Tests still fail (${check.cmd}) after two fix attempts. ${r.summary}` };
        break;
      }
      say(`Tests fail after that change (${check.cmd}); sending it back to fix them.`);
      r = await runTurn(
        worker,
        `You called done, but the project's tests fail:\n$ ${check.cmd}\n${check.output}\n\nFind the real cause and fix it (don't delete or weaken tests). Run the tests again, then call done.`,
        o.events,
        { maxSteps: 30, signal: o.signal },
      );
    }
    worker.procs.stopAll(); // dev servers started for this task don't outlive it
    if (r.status === "stopped") {
      say("Stopped in the middle of a task; it stays queued.");
      break;
    }
    const ok = r.status === "done";
    next.state = ok ? "x" : "!";
    next.note = ok ? undefined : r.summary.replace(/\s+/g, " ").slice(0, 160);
    save();
    note(`${ok ? "Done" : "Couldn't finish"}: ${next.text}\n\n${r.summary}`);
    await git(ws, "add -A");
    const msg = `${ok ? "" : "[unfinished] "}${next.text.slice(0, 68)}\n\n${r.summary.slice(0, 2000)}\n\nMade by Cobalt (continuous mode).`;
    const c = await runShell(`git commit -q -F -  <<'COBALT_MSG'\n${msg.replace(/COBALT_MSG/g, "")}\nCOBALT_MSG`, ws.root, 60);
    say(`${ok ? "✓ Done" : "✗ Couldn't finish"}: ${next.text}${c.code === 0 ? " (saved in git)" : ""}`);
    if (ok) finished++;
    // Three failures in a row usually means something outside the code is broken (network, setup). Pause.
    const lastThree = state.tasks.filter((t) => t.state !== " ").slice(-3);
    if (lastThree.length === 3 && lastThree.every((t) => t.state === "!")) {
      say("Three tasks in a row couldn't be finished. Stopping so you can take a look (see .cobalt/log.md).");
      break;
    }
  }
  return { finished, tasks: state.tasks };
}
