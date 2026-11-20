import type { Mode } from "./engines/index.ts";

export type ModelOption = {
  readonly id: string;
  readonly label: string;
};

/** Live Translate models that accept translationConfig. */
export const GEMINI_MODELS: readonly ModelOption[] = [
  {
    id: "gemini-3.5-live-translate-preview",
    label: "Gemini 3.5 Live Translate",
  },
];

const DEFAULT_MODEL = GEMINI_MODELS[0]!.id;

export const AZURE_MODEL: ModelOption = {
  id: "azure-speech-translation",
  label: "Azure Speech Translation",
};

export function listGeminiModels(): ModelOption[] {
  const extra = process.env.GEMINI_MODELS?.split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .filter((id) => !GEMINI_MODELS.some((model) => model.id === id))
    .map((id) => ({ id, label: id }));
  return [...GEMINI_MODELS, ...(extra ?? [])];
}

export function currentGeminiModel(): string {
  const raw = process.env.GEMINI_MODEL?.trim();
  if (raw && listGeminiModels().some((model) => model.id === raw)) {
    return raw;
  }
  return DEFAULT_MODEL;
}

export function isKnownGeminiModel(id: string): boolean {
  return listGeminiModels().some((model) => model.id === id);
}

/** FOH engine picker: Azure + every Gemini Live Translate model. */
export function listEngineChoices(): ModelOption[] {
  return [AZURE_MODEL, ...listGeminiModels()];
}

export function currentChoiceForMode(mode: Mode): string {
  if (mode.kind === "engine" && mode.id === "azure") {
    return AZURE_MODEL.id;
  }
  if (mode.kind === "engine" && mode.id === "gemini") {
    return currentGeminiModel();
  }
  // Fixture: no live engine yet — first dropdown choice until the user picks.
  return listEngineChoices()[0]!.id;
}

export function modeFromChoice(id: string): Mode {
  if (id === AZURE_MODEL.id) {
    return { kind: "engine", id: "azure" };
  }
  if (isKnownGeminiModel(id)) {
    return { kind: "engine", id: "gemini" };
  }
  throw new Error(`unknown engine/model ${id}`);
}

/** @deprecated prefer listEngineChoices — kept for any old call sites */
export function listModelsForEngine(
  engine: "fixture" | "gemini" | "azure",
): ModelOption[] {
  if (engine === "azure") return [AZURE_MODEL];
  if (engine === "fixture") {
    return [{ id: "fixture", label: "Rehearsal (no model)" }];
  }
  return listGeminiModels();
}

export function currentModelForEngine(
  engine: "fixture" | "gemini" | "azure",
): string {
  if (engine === "azure") return AZURE_MODEL.id;
  if (engine === "fixture") return "fixture";
  return currentGeminiModel();
}
