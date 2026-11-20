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
  if (raw === "gemini" || raw === "azure") {
    return { kind: "engine", id: raw };
  }
  if (raw !== undefined && raw.length > 0) {
    throw new Error(
      `ENGINE must be unset, gemini, or azure (got ${JSON.stringify(raw)})`,
    );
  }
  // No ENGINE: prefer a live engine when keys exist so Start is not a blank fixture
  // while the FOH dropdown looks like Azure/Gemini is already selected.
  if (env.AZURE_SPEECH_KEY?.trim()) {
    return { kind: "engine", id: "azure" };
  }
  if (env.GEMINI_API_KEY?.trim()) {
    return { kind: "engine", id: "gemini" };
  }
  return { kind: "fixture" };
}

export function selectEngine(id: EngineName): TranslationEngine {
  return engines[id];
}
