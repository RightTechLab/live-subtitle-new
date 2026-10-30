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
