// Talks to an OpenAI-compatible chat endpoint (NVIDIA's by default) with tool calling.
// Free models are often busy: every call retries with growing waits, then falls back to the next model.
import type { Config } from "./config.ts";

export type ToolCall = { id: string; name: string; args: string };
export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
export type Reply = { text: string; toolCalls: ToolCall[]; model: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LLM {
  private cfg: Config;
  /** Index of the model currently in use; moves on when one keeps failing. */
  private current = 0;
  onNotice: (msg: string) => void = () => {};
  /** How long to wait for the first model before also asking the next one. */
  hedgeMs = Number(process.env.COBALT_HEDGE_MS) || 15_000;

  constructor(cfg: Config) {
    this.cfg = cfg;
  }

  get model() {
    return this.cfg.models[this.current];
  }

  /** One request to one model. Throws a RetryableError when waiting or another model might help. */
  private async once(model: string, messages: Message[], tools: ToolSpec[], signal: AbortSignal): Promise<Reply> {
    const r = await fetch(this.cfg.baseUrl + "/chat/completions", {
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
      headers: { authorization: "Bearer " + this.cfg.apiKey, "content-type": "application/json" },
      body: JSON.stringify({ model, messages, tools: tools.map((t) => ({ type: "function", function: t })), temperature: 0.2, max_tokens: 8192 }),
    });
    const body = await r.text();
    if (!r.ok) throw new ModelError(`${model}: ${r.status === 429 || r.status >= 500 ? "busy" : "error"} (${r.status}) ${body.slice(0, 160)}`, r.status === 429 || r.status >= 500);
    const msg = JSON.parse(body).choices?.[0]?.message;
    if (!msg) throw new ModelError(`${model}: empty answer`, true);
    const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((t: { id?: string; function: { name: string; arguments?: string } }, i: number) => ({
      id: t.id || `call_${Date.now()}_${i}`,
      name: t.function.name,
      args: t.function.arguments || "{}",
    }));
    const text: string = msg.content ?? "";
    if (!toolCalls.length) toolCalls.push(...toolCallsInText(text));
    return { text: stripToolMarkup(text), toolCalls, model };
  }

  /**
   * Asks the current model; if it hasn't answered after `hedgeMs`, also asks the next one and takes
   * whichever answers first (free models sometimes stall for minutes). Failures fall through the list.
   */
  /** Per-model health: recent speed and when it last failed. Used to pick who goes first. */
  private health = new Map<string, { ms: number; failedAt: number; fails: number }>();

  private record(model: string, ok: boolean, ms: number) {
    const h = this.health.get(model) ?? { ms: 20_000, failedAt: 0, fails: 0 };
    if (ok) {
      h.ms = h.ms * 0.6 + ms * 0.4;
      h.fails = 0;
    } else {
      h.failedAt = Date.now();
      h.fails++;
    }
    this.health.set(model, h);
  }

  /** Models in the order to try: the current one, then healthy ones by speed; recently failed ones last. */
  order(): string[] {
    const now = Date.now(), models = this.cfg.models;
    const resting = (m: string) => {
      const h = this.health.get(m);
      return !!h && h.fails > 0 && now - h.failedAt < Math.min(10 * 60_000, 60_000 * 2 ** (h.fails - 1));
    };
    const rank = (m: string) => (this.health.get(m)?.ms ?? 15_000 + models.indexOf(m) * 1000); // untested: keep list order
    const cur = models[this.current];
    const rest = models.filter((m) => m !== cur).sort((a, b) => Number(resting(a)) - Number(resting(b)) || rank(a) - rank(b));
    return resting(cur) ? [...rest.filter((m) => !resting(m)), cur, ...rest.filter(resting)] : [cur, ...rest];
  }

  /**
   * Races the team: asks the best model; if it hasn't answered after `hedgeMs`, also asks the next,
   * and so on up to 3 at once. The first good answer wins and the others are cancelled. A model that
   * fails is rested for a while (longer each time) so the rest of the team carries on.
   */
  async chat(messages: Message[], tools: ToolSpec[], signal?: AbortSignal): Promise<Reply> {
    if (!this.cfg.apiKey) throw new Error("No API key. Put NVIDIA_API_KEY=... in ~/.ai-keys/nvidia.env, or set NVIDIA_API_KEY.");
    let lastErr = "";
    for (let round = 0; round < 4; round++) {
      if (signal?.aborted) throw new Error("Stopped.");
      const queue = this.order();
      const race = new AbortController();
      const stop = () => race.abort();
      signal?.addEventListener("abort", stop, { once: true });
      const timers: ReturnType<typeof setTimeout>[] = [];
      try {
        const reply = await new Promise<Reply>((resolve, reject) => {
          let running = 0, next = 0, settled = false;
          const errors: string[] = [];
          const launch = () => {
            if (settled || next >= queue.length || running >= 3) return;
            const model = queue[next++], t0 = Date.now();
            running++;
            this.once(model, messages, tools, race.signal).then(
              (r) => {
                this.record(model, true, Date.now() - t0);
                if (settled) return;
                settled = true;
                resolve(r);
              },
              (e) => {
                running--;
                if (!race.signal.aborted) {
                  this.record(model, false, 0);
                  errors.push((e as Error).message);
                }
                if (settled) return;
                if (next < queue.length) launch(); // failed fast: bring in the next one now
                else if (running === 0) {
                  settled = true;
                  reject(new Error(errors.slice(-3).join("; ") || "no answer"));
                }
              },
            );
          };
          launch();
          for (let i = 1; i < Math.min(queue.length, 6); i++) timers.push(setTimeout(launch, this.hedgeMs * i));
        });
        const idx = this.cfg.models.indexOf(reply.model);
        if (idx !== this.current && idx >= 0) {
          this.onNotice(`${reply.model.split("/").pop()} answered first; using it from now on.`);
          this.current = idx;
        }
        return reply;
      } catch (e) {
        if (signal?.aborted) throw new Error("Stopped.");
        lastErr = (e as Error).message;
        this.onNotice(`No model answered (${lastErr.slice(0, 120)}). Trying again…`);
        await sleep(Math.min(20_000, 3000 * 2 ** round));
      } finally {
        for (const t of timers) clearTimeout(t);
        race.abort(); // cancel the slower requests
        signal?.removeEventListener("abort", stop);
      }
    }
    throw new Error("No model answered. Last error: " + lastErr);
  }

  /** Ask a vision model about an image (data: URL). Tries each vision model, a few rounds. */
  async see(image: string, question: string, signal?: AbortSignal): Promise<string> {
    let lastErr = "";
    for (let round = 0; round < 3; round++) {
      for (const model of VISION_MODELS) {
        if (signal?.aborted) throw new Error("Stopped.");
        try {
          const r = await fetch(this.cfg.baseUrl + "/chat/completions", {
            method: "POST",
            signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(120_000)]),
            headers: { authorization: "Bearer " + this.cfg.apiKey, "content-type": "application/json" },
            body: JSON.stringify({ model, temperature: 0.1, max_tokens: 1500, messages: [{ role: "user", content: [{ type: "text", text: `${question}\n\nDescribe exactly what you see that answers this: text, layout, colours, errors. Say if something is unclear.` }, { type: "image_url", image_url: { url: image } }] }] }),
          });
          const body = await r.text();
          if (!r.ok) {
            lastErr = `${model}: ${r.status} ${body.slice(0, 120)}`;
            continue;
          }
          const text = stripToolMarkup(JSON.parse(body).choices?.[0]?.message?.content ?? "");
          if (text.trim()) return text.trim();
        } catch (e) {
          if (signal?.aborted) throw new Error("Stopped.");
          lastErr = `${model}: ${(e as Error).message}`;
        }
      }
      await sleep(3000 * (round + 1));
    }
    throw new Error("No vision model could look at the image right now. " + lastErr.slice(0, 200));
  }
}

/** Free NVIDIA models that read images, fastest first. */
export const VISION_MODELS = ["nvidia/nemotron-3.5-super-vl-120b-a12b", "qwen/qwen4-35b-a3b", "moonshotai/kimi-k3.1-pro", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"];

class ModelError extends Error {
  retryable: boolean;
  constructor(msg: string, retryable: boolean) {
    super(msg);
    this.retryable = retryable;
  }
}

/** Some open models write tool calls as text instead of using the tool-call field. Recover those. */
export function toolCallsInText(text: string): ToolCall[] {
  const out: ToolCall[] = [];
  const re = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    try {
      const j = JSON.parse(m[1]);
      if (j && typeof j.name === "string") out.push({ id: `call_t${out.length}_${Date.now()}`, name: j.name, args: JSON.stringify(j.arguments ?? j.parameters ?? {}) });
    } catch {
      /* not JSON: leave it as text */
    }
  }
  return out;
}

function stripToolMarkup(text: string) {
  return text.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}
