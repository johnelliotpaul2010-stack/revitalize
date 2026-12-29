// Free model services that speak the same (OpenAI-style) API. Omega uses every one you have a key for
// as a single team: when one service is down or out of free quota, the others carry on.
// Keys: an environment variable, or a file ~/.ai-keys/<id>.env containing VAR=key (keep it chmod 600).
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Provider = {
  id: string;
  name: string;
  baseUrl: string;
  keyVar: string;
  signup: string;
  /** Which of its models are free chat models worth testing. */
  pick?: (id: string) => boolean;
  /** Most models to test from this service (free quotas are small). */
  limit?: number;
};

export const PROVIDERS: Provider[] = [
  { id: "nvidia", name: "NVIDIA", baseUrl: "https://integrate.api.nvidia.com/v1", keyVar: "NVIDIA_API_KEY", signup: "https://build.nvidia.com (sign in → Get API Key)" },
  { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", keyVar: "GROQ_API_KEY", signup: "https://console.groq.com/keys", pick: (m) => !/whisper|tts|guard|orpheus|playai/i.test(m) },
  { id: "cerebras", name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1", keyVar: "CEREBRAS_API_KEY", signup: "https://cloud.cerebras.ai (API Keys)" },
  { id: "gemini", name: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyVar: "GEMINI_API_KEY", signup: "https://aistudio.google.com/apikey", pick: (m) => /gemini|gemma/i.test(m) && !/embed|image|tts|audio|live|veo|imagen/i.test(m), limit: 8 },
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", keyVar: "OPENROUTER_API_KEY", signup: "https://openrouter.ai/keys", pick: (m) => m.endsWith(":free"), limit: 12 },
  { id: "mistral", name: "Mistral", baseUrl: "https://api.mistral.ai/v1", keyVar: "MISTRAL_API_KEY", signup: "https://console.mistral.ai/api-keys (free Experiment plan)", pick: (m) => /codestral|devstral|mistral-(large|medium|small)-latest/i.test(m) },
  { id: "github", name: "GitHub Models", baseUrl: "https://models.github.ai/inference", keyVar: "GITHUB_MODELS_TOKEN", signup: "https://github.com/settings/personal-access-tokens (fine-grained token, permission Models: read)", limit: 10 },
  { id: "sambanova", name: "SambaNova", baseUrl: "https://api.sambanova.ai/v1", keyVar: "SAMBANOVA_API_KEY", signup: "https://cloud.sambanova.ai/apis" },
  { id: "huggingface", name: "Hugging Face", baseUrl: "https://router.huggingface.co/v1", keyVar: "HF_TOKEN", signup: "https://huggingface.co/settings/tokens (Read token, 'Make calls to Inference Providers')", limit: 10 },
];

export function providerKey(p: Provider): string {
  if (p.id === "nvidia" && process.env.OMEGA_API_KEY) return process.env.OMEGA_API_KEY;
  if (process.env[p.keyVar]) return process.env[p.keyVar]!;
  const f = join(homedir(), ".ai-keys", `${p.id}.env`);
  if (!existsSync(f)) return "";
  let text = "";
  try {
    text = readFileSync(f, "utf8");
  } catch {
    return ""; // unreadable (e.g. inside a sandbox that hides keys)
  }
  const m = new RegExp(`^${p.keyVar}=["']?([^"'\\r\\n]+)`, "m").exec(text);
  return m ? m[1].trim() : "";
}

/** Services you have a key for. */
export function activeProviders() {
  return PROVIDERS.filter((p) => providerKey(p));
}

/** "groq:llama-3.3-70b" → Groq + "llama-3.3-70b". Names with no known prefix are NVIDIA models. */
export function splitModel(model: string): { provider: Provider; model: string } {
  const i = model.indexOf(":");
  const p = i > 0 ? PROVIDERS.find((x) => x.id === model.slice(0, i)) : undefined;
  return p ? { provider: p, model: model.slice(i + 1) } : { provider: PROVIDERS[0], model };
}

/** Lists a service's models (prefixed, e.g. "groq:…"), filtered to the useful free chat ones. */
export async function listModels(p: Provider): Promise<string[]> {
  const key = providerKey(p);
  const url = p.id === "github" ? "https://models.github.ai/catalog/models" : p.baseUrl + "/models";
  const r = await fetch(url, { headers: { authorization: "Bearer " + key }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${p.name}: couldn't list models (${r.status})`);
  const j = await r.json();
  const items: { id?: string; name?: string }[] = Array.isArray(j) ? j : (j.data ?? j.models ?? []);
  let ids = items.map((m) => String(m.id ?? m.name ?? "").replace(/^models\//, "")).filter(Boolean);
  if (p.pick) ids = ids.filter(p.pick);
  ids = ids.filter((m) => !/embed|guard|safety|rerank|moderation|tts|whisper|transcribe|audio|image-gen|detector|pii|gliner|retriever|translate|decider|calibration|clip|reward|ocr|video/i.test(m));
  return ids.slice(0, p.limit ?? 40).map((m) => (p.id === "nvidia" ? m : `${p.id}:${m}`));
}
