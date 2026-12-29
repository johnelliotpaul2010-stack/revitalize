// Terminal interface.
//   cobalt                     chat about the current folder
//   cobalt "add a login page"  do one task, then exit
//   cobalt loop "goal"         keep working toward a goal on its own (continuous mode)
//   cobalt review [#pr|ref]    review a change for bugs
import { createInterface } from "node:readline/promises";
import { stdin, stdout, argv, exit } from "node:process";
import { newSession, runTurn, type AgentEvents } from "./agent.ts";
import { loadConfig } from "./config.ts";
import { LLM } from "./llm.ts";
import { runLoop } from "./loop.ts";
import { startWeb } from "./web.ts";
import { commentOnPr, formatFindings, review } from "./review.ts";
import { spawn } from "node:child_process";
import { Workspace, type ToolResult } from "./tools.ts";

const tty = stdout.isTTY;
const c = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = c("2"), bold = c("1"), blue = c("34"), green = c("32"), red = c("31"), yellow = c("33");

const HELP = `${bold("Cobalt")}: a coding agent for this folder.

  cobalt                         chat: ask for changes, answer its questions
  cobalt "task"                  do one task, then exit
  cobalt loop "goal"             continuous: plan, build, test and commit until the goal is met
  cobalt loop                    pick up the last continuous run where it stopped
  cobalt web                     open Cobalt in your browser (only this computer can reach it)
  cobalt review                  review your unsaved changes (or this branch) for bugs
  cobalt review 42               review GitHub pull request #42 (needs the gh tool)
  cobalt review <branch|commit>  review a branch or commit

Options
  --dir <folder>      work in another folder (default: here)
  --model <id>        use a specific model first
  --yes               chat mode: allow commands outside the safe list without asking
  --max-tasks <n>     continuous: stop after n finished tasks
  --hours <n>         continuous: stop after n hours
  --port <n>          web: port to use (default 4100)
  --no-open           web: don't open the browser automatically
  --comment           review: post the findings on the pull request

Continuous mode only runs ordinary dev commands, stays in the folder, commits locally,
and never pushes, publishes or deploys. Ctrl-C once stops after the current step.`;

function parseArgs(args: string[]) {
  const o: { dir: string; model?: string; yes: boolean; maxTasks?: number; hours?: number; port: number; open: boolean; comment: boolean; rest: string[] } = { dir: ".", yes: false, port: 4100, open: true, comment: false, rest: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dir") o.dir = args[++i];
    else if (a === "--model") o.model = args[++i];
    else if (a === "--yes" || a === "-y") o.yes = true;
    else if (a === "--max-tasks") o.maxTasks = Number(args[++i]);
    else if (a === "--hours") o.hours = Number(args[++i]);
    else if (a === "--port") o.port = Number(args[++i]);
    else if (a === "--no-open") o.open = false;
    else if (a === "--comment") o.comment = true;
    else if (a === "-h" || a === "--help") {
      console.log(HELP);
      exit(0);
    } else o.rest.push(a);
  }
  return o;
}

function short(args: string) {
  try {
    const a = JSON.parse(args);
    return a.command ?? a.path ?? a.pattern ?? "";
  } catch {
    return "";
  }
}

function events(): AgentEvents & { status: (m: string) => void } {
  return {
    text: (t) => console.log("\n" + t.trim() + "\n"),
    toolStart: (name, args) => {
      if (name === "run_command") console.log(dim(`  $ ${short(args)}`));
    },
    toolEnd: (name, r: ToolResult) => {
      if (name === "done" || name === "add_tasks") return;
      const line = name === "run_command" ? `    ${r.summary.replace(/^.*→/, "→")}` : `  ${r.summary}`;
      console.log(r.ok ? dim(line) : yellow(line));
    },
    notice: (m) => console.log(yellow("  ! " + m)),
    status: (m) => console.log("\n" + blue("● ") + bold(m)),
  };
}

const o = parseArgs(argv.slice(2));
const cfg = loadConfig(o.model);
if (!cfg.apiKey) {
  console.error(red("No API key found.") + " Put NVIDIA_API_KEY=... in ~/.ai-keys/nvidia.env (free key from build.nvidia.com).");
  exit(1);
}
let ws: Workspace;
try {
  ws = new Workspace(o.dir);
} catch {
  console.error(red(`Can't open folder ${o.dir}`));
  exit(1);
}
const llm = new LLM(cfg);
const rl = tty ? createInterface({ input: stdin, output: stdout }) : null;

// Ctrl-C: first press stops the current work, second press quits.
let ctrl = new AbortController(), presses = 0;
const onInterrupt = () => {
  if (++presses >= 2) exit(130);
  console.log(yellow("\n  Stopping… (Ctrl-C again to quit now)"));
  ctrl.abort();
};
process.on("SIGINT", onInterrupt);
rl?.on("SIGINT", onInterrupt); // readline catches Ctrl-C itself while waiting for input

const approve = async (what: string, detail: string) => {
  if (o.yes) return true;
  if (!rl) return false;
  const a = (await rl.question(`\n${yellow("? " + what + ":")}\n  ${detail.replace(/\n/g, "\n  ")}\n  Allow? [y/N] `)).trim().toLowerCase();
  return a === "y" || a === "yes";
};

const [first, ...more] = o.rest;
console.log(dim(`Cobalt · ${ws.root} · ${llm.model}`));

if (first === "web") {
  rl?.close();
  try {
    const w = await startWeb(ws, llm, o.port, {
      yes: o.yes,
      open: o.open ? (url) => spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref() : undefined,
    });
    console.log(`\n  ${bold("Cobalt is open in your browser:")}\n  ${w.url}\n\n  ${dim("Only this computer can reach it. Keep this window open; Ctrl-C to quit.")}\n`);
  } catch (e) {
    console.error(red((e as Error).message.includes("EADDRINUSE") ? `Port ${o.port} is busy. Try --port ${o.port + 1}.` : (e as Error).message));
    exit(1);
  }
  process.removeAllListeners("SIGINT");
  process.on("SIGINT", () => exit(0));
} else if (first === "review") {
  rl?.close();
  const t0 = Date.now();
  try {
    console.log(dim("Reviewing… (reads code only, changes nothing)"));
    const r = await review(ws, llm, { target: more[0], signal: ctrl.signal, events: events() });
    if (r.empty) console.log(`Nothing to review in ${r.title}.`);
    else {
      console.log(`\n${bold("Review of " + r.title.split("\n")[0])} ${dim(`(${Math.round((Date.now() - t0) / 1000)}s)`)}\n`);
      console.log(formatFindings(r.findings));
      if (r.dropped) console.log(dim(`\n(${r.dropped} finding(s) dropped: their quoted line isn't in the code, so they were likely mistaken.)`));
      if (o.comment && r.pr) {
        await commentOnPr(ws.root, r.pr, r.findings);
        console.log(green(`\nPosted on pull request #${r.pr}.`));
      } else if (o.comment) console.log(yellow("\n--comment only works with a pull request number."));
    }
    exit(r.findings?.some((f) => f.severity !== "risk") ? 1 : 0);
  } catch (e) {
    console.error(red((e as Error).message));
    exit(2);
  }
} else if (first === "loop") {
  const goal = more.join(" ").trim() || undefined;
  try {
    const ask = rl ? async (q: string) => (await rl.question(`\n${yellow("? " + q)}\n  ${dim("(Enter to let Cobalt decide)")} `)).trim() : undefined;
    const r = await runLoop(ws, llm, { goal, maxTasks: o.maxTasks, hours: o.hours, signal: ctrl.signal, events: events(), ask });
    console.log("\n" + bold(`Finished ${r.finished} task(s).`) + dim(" Progress: .cobalt/tasks.md · details: .cobalt/log.md · review: git log"));
  } catch (e) {
    console.error(red((e as Error).message));
    exit(1);
  }
  exit(0);
}

if (first !== "web") await chat();

async function chat() {
const session = newSession(ws, llm, approve, false);
process.on("exit", () => session.procs.stopAll()); // never leave its dev servers running
const doTurn = async (text: string) => {
  ctrl = new AbortController();
  presses = 0;
  const r = await runTurn(session, text, events(), { signal: ctrl.signal });
  if (r.status === "done") console.log("\n" + green("✓ ") + r.summary + "\n");
  else if (r.status === "gave_up") console.log("\n" + yellow("… ") + r.summary + "\n");
  else if (r.status === "error") console.log("\n" + red("✗ ") + r.summary + "\n");
  else if (r.status === "stopped") console.log(yellow("Stopped."));
};

if (o.rest.length) {
  await doTurn(o.rest.join(" "));
  rl?.close();
  exit(0);
}
if (!rl) {
  console.log(HELP);
  exit(0);
}
console.log(dim('Type what you want built or changed. "exit" to quit.\n'));
for (;;) {
  let line: string;
  try {
    line = (await rl.question(bold("› "))).trim();
  } catch {
    break; // Ctrl-D
  }
  if (!line) continue;
  if (line === "exit" || line === "quit") break;
  await doTurn(line);
}
rl.close();
exit(0);
}
