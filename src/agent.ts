// The loop: ask the model what to do, run the tools it picks, feed back the results, repeat until done.
import { platform } from "node:os";
import type { LLM, Message, ToolSpec } from "./llm.ts";
import { systemPrompt } from "./prompt.ts";
import { PARALLEL_SAFE, runTool, TOOL_SPECS, type Approver, type ToolResult, type Workspace } from "./tools.ts";
import { readMemory, repoMap } from "./repomap.ts";
import { BROWSER_SPECS, type Bridge } from "./browser.ts";
import { Processes } from "./processes.ts";

export type AgentEvents = {
  /** The model said something to the person. */
  text?: (t: string) => void;
  /** A tool is about to run / just ran. */
  toolStart?: (name: string, args: string) => void;
  toolEnd?: (name: string, r: ToolResult) => void;
  /** Background notes (model switches, trimming). */
  notice?: (msg: string) => void;
  /** Words of the reply as they arrive (shown live; `text` follows with the whole reply). */
  delta?: (t: string) => void;
};

export type RunResult = { status: "done" | "replied" | "gave_up" | "stopped" | "error"; summary: string; steps: number; tasks?: string[]; data?: unknown };

export type Session = {
  ws: Workspace;
  llm: LLM;
  approve: Approver;
  continuous: boolean;
  /** Conversation so far (kept across turns in chat mode). */
  messages: Message[];
  /** Chrome, when the extension is connected (website mode). */
  browser?: Bridge;
  page?: { url: string };
  /** Background programs this session started; stop them with procs.stopAll(). */
  procs: Processes;
};

function instructions(s: Pick<Session, "ws" | "continuous" | "browser">) {
  const os = { darwin: "macOS (commands run in sh)", win32: "Windows (commands run in cmd.exe: use Windows commands like dir, type, copy; use python not python3)", linux: "Linux (commands run in sh)" }[platform() as string] ?? platform();
  return systemPrompt({ root: s.ws.root, continuous: s.continuous, os, browser: !!s.browser, map: repoMap(s.ws.root), memory: readMemory(s.ws.root) });
}

export function newSession(ws: Workspace, llm: LLM, approve: Approver, continuous: boolean, browser?: Bridge): Session {
  return { ws, llm, approve, continuous, browser, page: { url: "" }, procs: new Processes(), messages: [{ role: "system", content: instructions({ ws, continuous, browser }) }] };
}

/** Old tool outputs are the bulk of the context. Shrink the oldest ones once the history gets long. */
export function compact(messages: Message[], budget = 160_000) {
  const size = () => messages.reduce((n, m) => n + JSON.stringify(m).length, 0);
  if (size() <= budget) return 0;
  let trimmed = 0;
  for (let i = 1; i < messages.length - 6 && size() > budget; i++) {
    const m = messages[i];
    if (m.role === "tool" && m.content.length > 300) {
      m.content = m.content.slice(0, 200) + "\n[older output trimmed to save space; run the tool again if you need it]";
      trimmed++;
    }
  }
  return trimmed;
}

export async function runTurn(
  s: Session,
  userText: string,
  ev: AgentEvents = {},
  opts: { maxSteps?: number; signal?: AbortSignal; tools?: ToolSpec[] } = {},
): Promise<RunResult> {
  const tools = opts.tools ?? (s.browser ? [...TOOL_SPECS, ...BROWSER_SPECS] : TOOL_SPECS);
  const maxSteps = opts.maxSteps ?? 60;
  // Fresh map and notes for every turn: earlier turns may have added files.
  s.messages[0] = { role: "system", content: instructions(s) };
  s.messages.push({ role: "user", content: userText });
  s.llm.onNotice = (m) => ev.notice?.(m);
  const seen = new Set<string>();
  let lastSummaries: string[] = [];
  let nudges = 0;
  for (let step = 1; step <= maxSteps; step++) {
    if (opts.signal?.aborted) return { status: "stopped", summary: "Stopped.", steps: step - 1 };
    if (compact(s.messages)) ev.notice?.("Trimmed old tool output to stay within the model's memory.");
    if (step === maxSteps - 8) {
      s.messages.push({ role: "user", content: `You have ${8} steps left for this task. If it already works, call done now. Otherwise finish the most important part, check it, and call done saying what's left.` });
    }
    let reply;
    try {
      reply = await s.llm.chat(s.messages, tools, opts.signal, ev.delta);
    } catch (e) {
      const msg = (e as Error).message;
      return { status: opts.signal?.aborted ? "stopped" : "error", summary: msg, steps: step };
    }
    s.messages.push({
      role: "assistant",
      content: reply.text || null,
      ...(reply.toolCalls.length ? { tool_calls: reply.toolCalls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.args } })) } : {}),
    });
    if (reply.text) ev.text?.(reply.text);

    if (!reply.toolCalls.length) {
      // In chat mode, a plain answer ends the turn. A continuous run must finish with done,
      // so nudge it (small models sometimes describe work instead of doing it).
      if (!s.continuous) return { status: "replied", summary: reply.text, steps: step };
      if (++nudges > 2) return { status: "gave_up", summary: reply.text || "Stopped without calling done.", steps: step };
      s.messages.push({ role: "user", content: "Continue working using the tools. When the task is finished and verified, call done with a summary." });
      continue;
    }

    // Look-only tools in the same reply run at the same time (reading 5 files takes as long as 1).
    const ctx = { ws: s.ws, approve: s.approve, continuous: s.continuous, signal: opts.signal, seen, browser: s.browser, page: s.page, procs: s.procs, see: (img: string, q: string) => s.llm.see(img, q, opts.signal) };
    const early = new Map<string, Promise<ToolResult>>();
    if (reply.toolCalls.length > 1) for (const c of reply.toolCalls) if (PARALLEL_SAFE.has(c.name)) early.set(c.id, runTool(c.name, c.args, ctx));
    for (const call of reply.toolCalls) {
      ev.toolStart?.(call.name, call.args);
      const r = await (early.get(call.id) ?? runTool(call.name, call.args, ctx));
      ev.toolEnd?.(call.name, r);
      s.messages.push({ role: "tool", tool_call_id: call.id, content: r.output });
      if (r.done) {
        // Answer any other calls in the same reply so the history stays valid, then finish.
        for (const other of reply.toolCalls.slice(reply.toolCalls.indexOf(call) + 1)) s.messages.push({ role: "tool", tool_call_id: other.id, content: "Skipped: the task was already finished." });
        const summary = call.name === "done" ? argText(call.args, "summary") : r.output;
        return { status: "done", summary, steps: step, tasks: r.tasks, data: r.data };
      }
      lastSummaries.push(r.summary);
    }

    // Stuck in a loop (same actions three times in a row)? Tell it to change approach.
    lastSummaries = lastSummaries.slice(-9);
    if (lastSummaries.length === 9) {
      const a = lastSummaries.slice(0, 3).join("|"), b = lastSummaries.slice(3, 6).join("|"), c = lastSummaries.slice(6).join("|");
      if (a === b && b === c) {
        s.messages.push({ role: "user", content: "You are repeating the same actions without progress. Stop, re-read the relevant code and the last error, and try a different approach." });
        lastSummaries = [];
      }
    }
  }
  return { status: "gave_up", summary: `Reached the ${maxSteps}-step limit for one task.`, steps: maxSteps };
}

function argText(args: string, key: string) {
  try {
    const v = JSON.parse(args)[key];
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}
