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
  async chat(messages: Message[], tools: ToolSpec[], signal?: AbortSignal): Promise<Reply> {
    if (!this.cfg.apiKey) throw new Error("No API key. Put NVIDIA_API_KEY=... in ~/.ai-keys/nvidia.env, or set NVIDIA_API_KEY.");
    const models = this.cfg.models;
    let lastErr = "";
    for (let round = 0; round < 4; round++) {
      if (signal?.aborted) throw new Error("Stopped.");
      const race = new AbortController();
      const stop = () => race.abort();
      signal?.addEventListener("abort", stop, { once: true });
      try {
        const reply = await new Promise<Reply>((resolve, reject) => {
          let running = 0, launched = 0, settled = false;
          const errors: string[] = [];
          const launch = () => {
            if (settled || launched >= Math.min(2, models.length)) return;
            const model = models[(this.current + launched) % models.length];
            launched++;
            running++;
            this.once(model, messages, tools, race.signal).then(
              (r) => {
                if (settled) return;
                settled = true;
                resolve(r);
              },
              (e) => {
                running--;
                errors.push(race.signal.aborted && !signal?.aborted ? "" : (e as Error).message);
                if (settled) return;
                if (launched < Math.min(2, models.length)) launch(); // the first failed fast: try the next now
                else if (running === 0) {
                  settled = true;
                  reject(new Error(errors.filter(Boolean).join("; ") || "no answer"));
                }
              },
            );
          };
          launch();
          setTimeout(launch, this.hedgeMs).unref?.();
        });
        const idx = models.indexOf(reply.model);
        if (idx !== this.current && idx >= 0) {
          this.onNotice(`${reply.model.split("/").pop()} answered first; using it from now on.`);
          this.current = idx;
        }
        return reply;
      } catch (e) {
        if (signal?.aborted) throw new Error("Stopped.");
        lastErr = (e as Error).message;
        this.onNotice(`No answer yet (${lastErr.slice(0, 120)}). Trying again…`);
        this.current = (this.current + 2) % models.length; // move on to models not tried this round
        await sleep(Math.min(20_000, 3000 * 2 ** round));
      } finally {
        race.abort(); // cancel the slower request
        signal?.removeEventListener("abort", stop);
      }
    }
    throw new Error("No model answered. Last error: " + lastErr);
  }
}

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
