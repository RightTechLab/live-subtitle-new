import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { readPcm, type PcmStream } from "../audio.ts";
import {
  utterance,
  type EngineSink,
  type EngineStartOpts,
  type TranslationEngine,
} from "../engine.ts";
import type { Lang } from "../shared/board-event.ts";

const DEDUPE_MS = 2500;
const DRAFT_MIN_MS = 80;

/**
 * One continuous TranslationRecognizer (F0: 1 concurrent session).
 * Fixed source from FOH direction — Azure multilingual LID disables interim
 * translations (Learn: "Intermediate translation results aren't available
 * when you use multi-lingual speech translation").
 */
let activeStop: (() => Promise<void>) | undefined;

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required for ENGINE=azure`);
  }
  return value;
}

function pcmChunkToArrayBuffer(chunk: Uint8Array): ArrayBuffer {
  return chunk.buffer.slice(
    chunk.byteOffset,
    chunk.byteOffset + chunk.byteLength,
  ) as ArrayBuffer;
}

function otherLang(source: Lang): Lang {
  return source === "en" ? "th" : "en";
}

function localeOf(source: Lang): string {
  return source === "th" ? "th-TH" : "en-US";
}

function translationOf(
  result: sdk.TranslationRecognitionResult,
  code: string,
): string {
  return (
    result.translations?.get(code)?.trim() ??
    result.translations?.get(code.split("-")[0]!)?.trim() ??
    ""
  );
}

function pairFrom(
  source: Lang,
  result: sdk.TranslationRecognitionResult,
  allowPlaceholder: boolean,
): { source: Lang; text: { en: string; th: string } } | null {
  const spoken = result.text?.trim() ?? "";
  if (spoken.length === 0) return null;

  const target = otherLang(source);
  const translated = translationOf(result, target);
  if (!translated && !allowPlaceholder) return null;

  const filler = translated.length > 0 ? translated : "…";
  if (source === "en") {
    return { source: "en", text: { en: spoken, th: filler } };
  }
  return { source: "th", text: { en: filler, th: spoken } };
}

function startRecognition(recognizer: sdk.TranslationRecognizer): Promise<void> {
  return new Promise((resolve, reject) => {
    recognizer.startContinuousRecognitionAsync(
      () => resolve(),
      (err) => reject(new Error(err)),
    );
  });
}

function stopRecognition(recognizer: sdk.TranslationRecognizer): Promise<void> {
  return new Promise((resolve) => {
    recognizer.stopContinuousRecognitionAsync(
      () => resolve(),
      () => resolve(),
    );
  });
}

export const azureEngine: TranslationEngine = {
  async start(sink: EngineSink, opts?: EngineStartOpts) {
    const key = requireEnv("AZURE_SPEECH_KEY");
    const region = requireEnv("AZURE_SPEECH_REGION");
    const source: Lang = opts?.source === "th" ? "th" : "en";
    const target = otherLang(source);

    let pcm: PcmStream | undefined;
    let stopped = false;
    let lastEmit = { en: "", th: "", at: 0 };
    let lastDraft = { en: "", th: "", at: 0 };

    const format = sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
    const push = sdk.AudioInputStream.createPushStream(format);
    const audio = sdk.AudioConfig.fromStreamInput(push);
    const config = sdk.SpeechTranslationConfig.fromSubscription(key, region);
    // Fixed source → interim recognizing + translating events (not multilingual).
    config.speechRecognitionLanguage = localeOf(source);
    config.addTargetLanguage(target);
    const recognizer = new sdk.TranslationRecognizer(config, audio);

    const publishFinal = (result: sdk.TranslationRecognitionResult) => {
      const pair = pairFrom(source, result, false);
      if (!pair) return;
      const now = Date.now();
      if (
        pair.text.en === lastEmit.en &&
        pair.text.th === lastEmit.th &&
        now - lastEmit.at < DEDUPE_MS
      ) {
        return;
      }
      try {
        sink.final(utterance(pair.source, pair.text));
        lastEmit = { en: pair.text.en, th: pair.text.th, at: now };
        lastDraft = { en: "", th: "", at: 0 };
        console.log(
          `azure block ${pair.source}: en=${JSON.stringify(pair.text.en)} th=${JSON.stringify(pair.text.th)}`,
        );
      } catch (err) {
        console.error(
          "azure skipped utterance:",
          err instanceof Error ? err.message : err,
        );
      }
    };

    const publishDraft = (result: sdk.TranslationRecognitionResult) => {
      if (!sink.draft) return;
      const pair = pairFrom(source, result, true);
      if (!pair) return;
      const now = Date.now();
      if (pair.text.en === lastDraft.en && pair.text.th === lastDraft.th) {
        return;
      }
      if (now - lastDraft.at < DRAFT_MIN_MS) return;
      lastDraft = { en: pair.text.en, th: pair.text.th, at: now };
      try {
        sink.draft(pair.text);
        console.log(
          `azure draft ${pair.source}: en=${JSON.stringify(pair.text.en)} th=${JSON.stringify(pair.text.th)}`,
        );
      } catch (err) {
        console.error(
          "azure skipped draft:",
          err instanceof Error ? err.message : err,
        );
      }
    };

    recognizer.recognizing = (_s, e) => {
      if (stopped) return;
      if (
        e.result.reason === sdk.ResultReason.TranslatingSpeech ||
        (e.result.text?.trim()?.length ?? 0) > 0
      ) {
        publishDraft(e.result);
      }
    };
    recognizer.recognized = (_s, e) => {
      if (stopped) return;
      if (e.result.reason === sdk.ResultReason.TranslatedSpeech) {
        publishFinal(e.result);
        return;
      }
      if (e.result.reason === sdk.ResultReason.RecognizedSpeech) {
        console.warn(
          "azure recognized speech but not translated:",
          JSON.stringify(e.result.text ?? ""),
        );
        return;
      }
      if (e.result.reason === sdk.ResultReason.NoMatch) {
        console.warn("azure NoMatch (silence / unclear audio)");
      }
    };
    recognizer.canceled = (_s, e) => {
      if (stopped) return;
      if (e.reason === sdk.CancellationReason.Error) {
        console.error("azure recognizer canceled:", e.errorDetails);
      }
    };
    recognizer.sessionStarted = () => {
      console.log("azure session started");
    };
    recognizer.sessionStopped = () => {
      console.log("azure session stopped");
    };

    try {
      await startRecognition(recognizer);
    } catch (err) {
      try {
        recognizer.close();
      } catch {
        /* ignore */
      }
      try {
        push.close();
      } catch {
        /* ignore */
      }
      throw err;
    }

    console.log(
      `azure recognizer open (fixed ${localeOf(source)} → ${target})`,
    );

    pcm = readPcm();
    console.log(
      `azure capture started device=${process.env.AUDIO_DEVICE?.trim() || "0"} region=${region}`,
    );

    activeStop = async () => {
      stopped = true;
      await pcm?.stop();
      await stopRecognition(recognizer);
      try {
        push.close();
      } catch {
        /* ignore */
      }
      try {
        recognizer.close();
      } catch {
        /* ignore */
      }
      activeStop = undefined;
    };

    void (async () => {
      try {
        for await (const chunk of pcm!) {
          if (stopped) break;
          push.write(pcmChunkToArrayBuffer(chunk));
        }
      } catch (err) {
        if (!stopped) {
          console.error(
            "azure audio pump failed:",
            err instanceof Error ? err.message : err,
          );
        }
      }
    })();
  },

  async stop() {
    if (activeStop) await activeStop();
  },
};
