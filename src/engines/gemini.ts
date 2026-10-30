import type { TranslationEngine } from "../engine.ts";

export const geminiEngine: TranslationEngine = {
  async start() {
    // TODO: open a Gemini Live Translate session.
    // Read GEMINI_API_KEY inside this file only.
    // Pull PCM from readPcm(). Drop vendor partials here.
    // Call sink once per end-of-turn when both en and th are nonempty.
    throw new Error(
      "gemini adapter is not implemented; review before adding keys",
    );
  },
  async stop() {},
};
