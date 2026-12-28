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

// Picked by testing tool use on NVIDIA's free catalog (2026-12-29): Lightning answered in ~5s,
// Qwen 4 and Laguna (a coding model) were right but slow; the big ones were too busy that day.
// Override with --model or COBALT_MODEL.
export const DEFAULT_MODELS = [
  "nvidia/nemotron-3.5-lightning-30b-a3b",
  "qwen/qwen4-35b-a3b",
  "poolside/laguna-xs-2.1",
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
