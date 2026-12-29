// Settings: where the model lives, which one to use, and the key to reach it.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Config = {
  apiKey: string;
  baseUrl: string;
  /** Tried in order: if one keeps failing, the next takes over. */
  models: string[];
};

// Benchmarked on NVIDIA's free catalog (2026-12-29, "write slugify via a tool call, then run 4 checks"):
// Laguna (a coding model) 2-6s, Qwen 4 2-6s, Lightning ~13s, all 4/4 correct; the big ones were too busy.
// Override with --model or COBALT_MODEL.
export const DEFAULT_MODELS = [
  "poolside/laguna-xs-2.1",
  "qwen/qwen4-35b-a3b",
  "nvidia/nemotron-3.5-lightning-30b-a3b",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.3-flash",
];

function keyFromFile(): string {
  const f = join(homedir(), ".ai-keys", "nvidia.env");
  if (!existsSync(f)) return "";
  const m = /^NVIDIA_API_KEY=["']?([^"'\r\n]+)/m.exec(readFileSync(f, "utf8"));
  return m ? m[1].trim() : "";
}

export function loadConfig(model?: string): Config {
  const apiKey = process.env.COBALT_API_KEY || process.env.NVIDIA_API_KEY || keyFromFile();
  const first = model || process.env.COBALT_MODEL;
  return {
    apiKey,
    baseUrl: (process.env.COBALT_BASE_URL || "https://integrate.api.nvidia.com/v1").replace(/\/$/, ""),
    models: first ? [first, ...DEFAULT_MODELS.filter((m) => m !== first)] : DEFAULT_MODELS,
  };
}
