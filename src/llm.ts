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

  constructor(cfg: Config) {
    this.cfg = cfg;
  }

  get model() {
    return this.cfg.models[this.current];
  }

  async chat(messages: Message[], tools: ToolSpec[], signal?: AbortSignal): Promise<Reply> {
    if (!this.cfg.apiKey) throw new Error("No API key. Put NVIDIA_API_KEY=... in ~/.ai-keys/nvidia.env, or set NVIDIA_API_KEY.");
    let lastErr = "";
    for (let m = 0; m < this.cfg.models.length; m++) {
      const model = this.cfg.models[(this.current + m) % this.cfg.models.length];
      for (let attempt = 0; attempt < 5; attempt++) {
        if (signal?.aborted) throw new Error("Stopped.");
        try {
          const r = await fetch(this.cfg.baseUrl + "/chat/completions", {
            method: "POST",
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
            headers: { authorization: "Bearer " + this.cfg.apiKey, "content-type": "application/json" },
            body: JSON.stringify({
              model,
              messages,
              tools: tools.map((t) => ({ type: "function", function: t })),
              temperature: 0.2,
              max_tokens: 8192,
            }),
          });
          const body = await r.text();
          if (r.status === 429 || r.status >= 500) {
            lastErr = `${model}: busy (${r.status})`;
            await sleep(Math.min(30_000, 2000 * 2 ** attempt));
            continue;
          }
          if (!r.ok) {
            lastErr = `${model}: ${r.status} ${body.slice(0, 200)}`;
            break; // a 4xx won't fix itself: try the next model
          }
          const msg = JSON.parse(body).choices?.[0]?.message ?? {};
          const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((t: { id?: string; function: { name: string; arguments?: string } }, i: number) => ({
            id: t.id || `call_${Date.now()}_${i}`,
            name: t.function.name,
            args: t.function.arguments || "{}",
          }));
          const text: string = msg.content ?? "";
          if (!toolCalls.length) toolCalls.push(...toolCallsInText(text));
          if (m > 0) {
            this.current = (this.current + m) % this.cfg.models.length;
            this.onNotice(`Switched to ${model} (the previous model kept failing).`);
          }
          return { text: stripToolMarkup(text), toolCalls, model };
        } catch (e) {
          if (signal?.aborted) throw new Error("Stopped.");
          lastErr = `${model}: ${(e as Error).message}`;
          await sleep(Math.min(30_000, 2000 * 2 ** attempt));
        }
      }
      this.onNotice(`${lastErr}. Trying another model…`);
    }
    throw new Error("No model answered. Last error: " + lastErr);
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
