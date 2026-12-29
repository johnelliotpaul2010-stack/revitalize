// Settings: where the model lives, which one to use, and the key to reach it.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { savedTeam } from "./models.ts";
import { activeProviders, providerKey, PROVIDERS } from "./providers.ts";

export type Config = {
  apiKey: string;
  baseUrl: string;
  /** Tried in order: if one keeps failing, the next takes over. */
  models: string[];
};

// Benchmarked 2026-12-29 (3 coding tasks each, code run against checks, all 18 chat models at once):
// these 6 passed, best first. `omega models` re-tests and saves a fresh team to ~/.omega/models.json.
// The rest were too busy that day and stay on as reserves. Override with --model or OMEGA_MODEL.
export const DEFAULT_MODELS = [
  "poolside/laguna-xs-2.1", // 100%, 7.8s
  "nvidia/nemotron-3.5-lightning-30b-a3b", // 100%, 8.7s
  "qwen/qwen4-35b-a3b", // 100%, 9.9s
  "nvidia/nemotron-3.5-super-vl-120b-a12b", // 100%, 10.2s
  "thinkingmachines/inkling-2-mini", // 100%, 25.8s
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", // 83%, 23.1s
  // reserves
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.3-flash",
  "stepfun-ai/step-5-preview",
  "thinkingmachines/inkling-2-small",
  "minimaxai/minimax-m3.1-flash",
];


export function loadConfig(model?: string): Config {
  const apiKey = providerKey(PROVIDERS[0]);
  const first = model || process.env.OMEGA_MODEL;
  // The team from the last `omega models` run, then the built-in list as reserves.
  // Saved models from services whose key was since removed are skipped.
  const have = new Set(activeProviders().map((p) => p.id));
  const usable = (m: string) => !m.includes(":") || have.has(m.slice(0, m.indexOf(":"))) || !/^[a-z]+:/.test(m);
  const team = [...new Set([...savedTeam(), ...DEFAULT_MODELS])].filter(usable);
  return {
    apiKey,
    baseUrl: (process.env.OMEGA_BASE_URL || "https://integrate.api.nvidia.com/v1").replace(/\/$/, ""),
    models: first ? [first, ...team.filter((m) => m !== first)] : team,
  };
}
