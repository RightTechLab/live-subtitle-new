import type { TranslationEngine } from "../engine.ts";

export const azureEngine: TranslationEngine = {
  async start() {
    // TODO: Azure Speech Translation from AZURE_SPEECH_KEY and AZURE_SPEECH_REGION.
    // Read those env vars inside this file only.
    // Pull PCM from readPcm(). Subscribe to recognized only; ignore recognizing.
    // One recognized result → one sink Utterance with both language strings.
    throw new Error(
      "azure adapter is not implemented; review before adding keys",
    );
  },
  async stop() {},
};
