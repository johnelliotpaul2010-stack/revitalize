// `omega models`: test every chat model in the catalog at once on real coding tasks (their code is
// run against checks), then save the ones that pass as Omega's team, best first, in
// ~/.omega/models.json. Rerun any time: new models join, broken ones drop out.
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import vm from "node:vm";
import type { Config } from "./config.ts";
import { activeProviders, listModels, providerKey, splitModel } from "./providers.ts";

export const TEAM_FILE = join(process.env.OMEGA_HOME || join(homedir(), ".omega"), "models.json");

// Not chat models: embeddings, safety filters, detectors, retrievers, translators and the like.
const NOT_CHAT = /embed|guard|safety|detector|pii|gliner|retriever|translate|decider|calibration|clip|reward|rerank|parse|ocr|asr|tts|whisper|video|cosmos-(predict|transfer)/i;

type Check = [unknown[], unknown];
const TASKS: { ask: string; fn: string; checks: Check[] }[] = [
  {
    ask: "Create slug.js exporting (module.exports = { slugify }) slugify(text): lowercase; every run of characters that aren't a-z or 0-9 becomes one hyphen; trim hyphens at both ends.",
    fn: "slugify",
    checks: [[["Hello, World!"], "hello-world"], [["  --Already--Slugged--  "], "already-slugged"], [["Café 2026 ✨ news"], "caf-2026-news"], [[""], ""]],
  },
  {
    ask: "Create dur.js exporting (module.exports = { parseDuration }) parseDuration(s): strings like '1h30m', '45s', '2h', '1h2m3s' become total seconds (number). Invalid input ('', '5x', 'h') returns null.",
    fn: "parseDuration",
    checks: [[["1h30m"], 5400], [["45s"], 45], [["1h2m3s"], 3723], [["5x"], null], [[""], null], [["h"], null]],
  },
  {
    ask: "Create chunk.js exporting (module.exports = { chunk }) chunk(arr, size): split an array into arrays of length size (the last may be shorter). size < 1 throws an Error. Don't modify the input.",
    fn: "chunk",
    checks: [[[[1, 2, 3, 4, 5], 2], [[1, 2], [3, 4], [5]]], [[[], 3], []], [[[1, 2], 5], [[1, 2]]], [[[1], 0], "THROWS"]],
  },
];
const TOOLS = [{ type: "function", function: { name: "write_file", description: "Create a file", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } }];

/** Run the model's code in a separate VM context (no require, no process) with a time limit. Not a hard
 *  security boundary, but the code comes from harmless tasks we wrote. */
export function score(code: string, fn: string, checks: Check[]): number {
  const sandbox: Record<string, unknown> = { module: { exports: {} } };
  sandbox.exports = (sandbox.module as { exports: object }).exports;
  try {
    vm.runInNewContext(code, sandbox, { timeout: 2000 });
  } catch {
    return 0;
  }
  const ex = (sandbox.module as { exports: Record<string, unknown> }).exports;
  const f = (typeof ex === "function" ? ex : ex[fn]) as ((...a: unknown[]) => unknown) | undefined;
  if (typeof f !== "function") return 0;
  let pass = 0;
  for (const [args, want] of checks) {
    try {
      sandbox.__f = f;
      sandbox.__a = JSON.stringify(args);
      const got = vm.runInNewContext("JSON.stringify(__f(...JSON.parse(__a)))", sandbox, { timeout: 2000 });
      if (want !== "THROWS" && got === JSON.stringify(want)) pass++;
    } catch {
      if (want === "THROWS") pass++;
    }
  }
  return pass / checks.length;
}

async function tryTask(cfg: Config, model: string, t: (typeof TASKS)[number], timeoutMs: number) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = Date.now();
    try {
      const { provider, model: name } = splitModel(model);
      const nvidia = provider.id === "nvidia" || !model.includes(":");
      const r = await fetch((nvidia ? cfg.baseUrl : provider.baseUrl) + "/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: "Bearer " + (nvidia ? cfg.apiKey : providerKey(provider)), "content-type": "application/json" },
        body: JSON.stringify({ model: nvidia && !model.includes(":") ? model : name, tools: TOOLS, temperature: 0.2, max_tokens: 3000, messages: [{ role: "system", content: "You are a precise coding agent. Always answer by calling a tool." }, { role: "user", content: t.ask }] }),
      });
      if (r.status === 429 || r.status >= 500) {
        await new Promise((z) => setTimeout(z, 3000));
        continue;
      }
      const j = await r.json();
      const ms = Date.now() - t0;
      const msg = j.choices?.[0]?.message;
      let code: string | undefined;
      const call = msg?.tool_calls?.[0]?.function;
      if (call) code = JSON.parse(call.arguments || "{}").content;
      else {
        const m = /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/.exec(msg?.content || "");
        if (m) code = JSON.parse(m[1]).arguments?.content;
      }
      if (typeof code !== "string") return { ms, s: 0, note: r.ok ? "no tool call" : `error ${r.status}` };
      return { ms, s: score(code, t.fn, t.checks) };
    } catch (e) {
      if (attempt === 1) return { ms: Date.now() - t0, s: 0, note: (e as Error).name === "TimeoutError" ? "too slow" : "unreachable" };
    }
  }
  return { ms: 0, s: 0, note: "busy" };
}

export type ModelResult = { model: string; accuracy: number; seconds: number; note: string };

export async function benchmark(cfg: Config, opts: { timeoutMs?: number; onResult?: (r: ModelResult) => void; onError?: (msg: string) => void } = {}): Promise<ModelResult[]> {
  // Every service you have a key for, all at once.
  const lists = await Promise.all(activeProviders().map((p) => listModels(p).catch((e) => (opts.onError?.((e as Error).message), [] as string[]))));
  const ids = lists.flat().filter((id) => !NOT_CHAT.test(id));
  const results = await Promise.all(
    ids.map(async (model) => {
      const res = [];
      for (const t of TASKS) res.push(await tryTask(cfg, model, t, opts.timeoutMs ?? 90_000));
      const ok = res.filter((x) => x.s > 0);
      const out: ModelResult = {
        model,
        accuracy: res.reduce((a, x) => a + x.s, 0) / TASKS.length,
        seconds: ok.length ? ok.reduce((a, x) => a + x.ms, 0) / ok.length / 1000 : 0,
        note: [...new Set(res.map((x) => x.note).filter(Boolean))].join(", "),
      };
      opts.onResult?.(out);
      return out;
    }),
  );
  return results.sort((a, b) => b.accuracy - a.accuracy || a.seconds - b.seconds);
}

/** The team: every model that got at least 2/3 right, best accuracy then speed. */
export function pickTeam(results: ModelResult[]): string[] {
  return results.filter((r) => r.accuracy >= 0.66).map((r) => r.model);
}

export function saveTeam(results: ModelResult[]) {
  mkdirSync(dirname(TEAM_FILE), { recursive: true });
  writeFileSync(TEAM_FILE, JSON.stringify({ tested: new Date().toISOString(), team: pickTeam(results), results }, null, 2));
}

export function savedTeam(): string[] {
  try {
    if (!existsSync(TEAM_FILE)) return [];
    const team = JSON.parse(readFileSync(TEAM_FILE, "utf8")).team;
    return Array.isArray(team) ? team.filter((m: unknown) => typeof m === "string") : [];
  } catch {
    return [];
  }
}
