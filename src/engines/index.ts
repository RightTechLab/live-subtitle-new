import type { TranslationEngine } from "../engine.ts";
import { azureEngine } from "./azure.ts";
import { geminiEngine } from "./gemini.ts";

export const engines = {
  gemini: geminiEngine,
  azure: azureEngine,
} as const satisfies Record<string, TranslationEngine>;

export type EngineName = keyof typeof engines;

export type Mode =
  | { readonly kind: "fixture" }
  | { readonly kind: "engine"; readonly id: EngineName };

export function readMode(env: NodeJS.ProcessEnv): Mode {
  const raw = env.ENGINE?.trim();
  if (raw === undefined || raw.length === 0) {
    return { kind: "fixture" };
  }
  if (raw === "gemini" || raw === "azure") {
    return { kind: "engine", id: raw };
  }
  throw new Error(
    `ENGINE must be unset, gemini, or azure (got ${JSON.stringify(raw)})`,
  );
}

export function selectEngine(id: EngineName): TranslationEngine {
  return engines[id];
}
