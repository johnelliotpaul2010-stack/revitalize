// Terminal interface.
//   omega                     chat about the current folder
//   omega "add a login page"  do one task, then exit
//   omega loop "goal"         keep working toward a goal on its own (continuous mode)
//   omega review [#pr|ref]    review a change for bugs
import { createInterface } from "node:readline/promises";
import { stdin, stdout, argv, exit } from "node:process";
import { newSession, runTurn, type AgentEvents } from "./agent.ts";
import { loadConfig } from "./config.ts";
import { LLM } from "./llm.ts";
import { runLoop } from "./loop.ts";
import { startWeb } from "./web.ts";
import { commentOnPr, formatFindings, review } from "./review.ts";
import { benchmark, pickTeam, saveTeam, TEAM_FILE } from "./models.ts";
import { PROVIDERS, providerKey } from "./providers.ts";
import { chmodSync, mkdirSync as mkdirS, writeFileSync as writeF } from "node:fs";
import { homedir } from "node:os";
import { join as joinP } from "node:path";
import { spawn } from "node:child_process";
import { Workspace, type ToolResult } from "./tools.ts";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { version } = require("../package.json");

const tty = stdout.isTTY;
const c = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = c("2"), bold = c("1"), blue = c("34"), green = c("32"), red = c("31"), yellow = c("33");

const HELP = `${bold("Omega")}: a coding agent for this folder.

  omega                         open the Omega app in your browser
  omega chat                    chat in the terminal instead
  omega autostart on|off        start Omega when you log in (so the installed app always works)
  omega "task"                  do one task, then exit
  omega loop "goal"             continuous: plan, build, test and commit until the goal is met
  omega loop                    pick up the last continuous run where it stopped
  omega web                     open Omega in your browser (only this computer can reach it)
  omega keys                    free model services: which have a key, where to get one
  omega keys add <service>      save a key for a service (typed hidden, stored in ~/.ai-keys)
  omega models                  test every free model and pick the team (a few minutes)
  omega review                  review your unsaved changes (or this branch) for bugs
  omega review 42               review GitHub pull request #42 (needs the gh tool)
  omega review <branch|commit>  review a branch or commit
  omega doctor                  check your system health (Node, sandbox, AI keys, NVIDIA)
  omega version                 print the Omega version (also --version, -v)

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
    } else if (a === "version" || a === "--version" || a === "-v") {
      console.log(`omega-ai ${version}`);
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

// Doctor command doesn't need API key or workspace
if (o.rest[0] === "doctor") {
  const { checkNodeVersion, checkOS, checkSandbox, checkProviders, checkNVIDIA } = await import("./doctor.ts");
  const offline = o.rest.includes("--offline");
  console.log(bold("Omega Health Check\n"));
  console.log(checkNodeVersion());
  console.log(checkOS());
  console.log(checkSandbox());
  console.log(checkProviders());
  console.log(await checkNVIDIA(offline));
  exit(0);
}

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

const [first0, ...more] = o.rest;
// Omega is website-first: plain `omega` opens the app. `omega chat` is the terminal chat.
const first = first0 === undefined ? "web" : first0 === "chat" ? undefined : first0;
console.log(dim(`Omega · ${ws.root} · ${llm.model}`));

if (first === "autostart") {
  const { autostart } = await import("./autostart.ts");
  console.log(await autostart(more[0] === "off" ? "off" : more[0] === "on" ? "on" : "status", o.port));
  exit(0);
}
if (first === "web") {
  // Already running (e.g. started at login)? Just open it.
  const running = await fetch(`http://127.0.0.1:${o.port}/api/ping`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok).catch(() => false);
  if (running) {
    if (o.open) openUrl(`http://localhost:${o.port}/`);
    console.log(`Omega is already running: http://localhost:${o.port}/`);
    exit(0);
  }
  rl?.close();
  try {
    const w = await startWeb(ws, llm, o.port, {
      yes: o.yes,
      open: o.open ? openUrl : undefined,
    });
    console.log(`\n  ${bold("Omega is open in your browser:")}\n  ${w.url}\n\n  ${dim("Only this computer can reach it. Keep this window open; Ctrl-C to quit.")}\n`);
  } catch (e) {
    console.error(red((e as Error).message.includes("EADDRINUSE") ? `Port ${o.port} is busy. Try --port ${o.port + 1}.` : (e as Error).message));
    exit(1);
  }
  process.removeAllListeners("SIGINT");
  process.on("SIGINT", () => exit(0));
} else if (first === "keys") {
  if (more[0] === "add") {
    const p = PROVIDERS.find((x) => x.id === more[1]);
    if (!p) {
      console.log(`Which service? One of: ${PROVIDERS.map((x) => x.id).join(", ")}`);
      exit(1);
    }
    console.log(`Get a free key at: ${p.signup}`);
    // Read without echoing, so the key isn't shown on screen or kept in the terminal history.
    const key = await new Promise<string>((resolve) => {
      stdout.write(`Paste your ${p.name} key (hidden), then Enter: `);
      let buf = "";
      stdin.setRawMode?.(true);
      stdin.resume();
      stdin.setEncoding("utf8");
      stdin.on("data", (ch: string) => {
        for (const c of ch) {
          if (c === "\r" || c === "\n") {
            stdin.setRawMode?.(false);
            stdin.pause();
            stdout.write("\n");
            return resolve(buf.trim());
          }
          if (c === "\u0003") exit(130);
          if (c === "\u007f") buf = buf.slice(0, -1);
          else buf += c;
        }
      });
    });
    if (!key || /\s/.test(key)) {
      console.log(red("That doesn't look like a key; nothing saved."));
      exit(1);
    }
    const dir = joinP(homedir(), ".ai-keys");
    mkdirS(dir, { recursive: true, mode: 0o700 });
    const f = joinP(dir, `${p.id}.env`);
    writeF(f, `${p.keyVar}=${key}\n`, { mode: 0o600 });
    chmodSync(f, 0o600);
    console.log(green(`Saved to ${f} (only you can read it).`) + ` Now run ${bold("omega models")} to test its models and add the good ones to the team.`);
    exit(0);
  }
  console.log(bold("Free model services") + dim("  (more keys = a bigger team that covers for each other)\n"));
  for (const p of PROVIDERS) console.log(`  ${providerKey(p) ? green("✓ key ") : dim("no key")}  ${p.name.padEnd(14)} ${dim(p.signup)}`);
  console.log(`\n  Add one: ${bold("omega keys add groq")}   then: ${bold("omega models")}`);
  exit(0);
} else if (first === "models") {
  rl?.close();
  console.log(dim("Testing every chat model at once on 3 coding tasks (their code is run against checks)…\n"));
  const results = await benchmark(loadConfig(), { onResult: (r) => console.log(`  ${r.accuracy >= 0.66 ? green("✓") : red("✗")} ${r.model.padEnd(46)} ${String(Math.round(r.accuracy * 100)).padStart(3)}%  ${r.seconds ? r.seconds.toFixed(1) + "s" : ""} ${dim(r.note)}`) });
  saveTeam(results);
  const team = pickTeam(results);
  console.log(`\n${bold(`Team: ${team.length} model(s)`)}, best first:\n  ${team.join("\n  ") || "(none passed; keeping the built-in list)"}\n${dim("Saved to " + TEAM_FILE + ". Omega races them and rests any that fail.")}`);
  exit(0);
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
    const ask = rl ? async (q: string) => (await rl.question(`\n${yellow("? " + q)}\n  ${dim("(Enter to let Omega decide)")} `)).trim() : undefined;
    const r = await runLoop(ws, llm, { goal, maxTasks: o.maxTasks, hours: o.hours, signal: ctrl.signal, events: events(), ask });
    console.log("\n" + bold(`Finished ${r.finished} task(s).`) + dim(" Progress: .omega/tasks.md · details: .omega/log.md · review: git log"));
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

/** Opens a web address in the default browser on macOS, Windows or Linux. */
function openUrl(url: string) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url.replace(/&/g, "^&")]] : ["xdg-open", [url]];
  try {
    spawn(cmd as string, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => console.log(`Open ${url} in your browser.`)).unref();
  } catch {
    console.log(`Open ${url} in your browser.`);
  }
}
