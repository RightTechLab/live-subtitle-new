import { GoogleGenAI, Modality } from "@google/genai";
import { readPcm, type PcmStream } from "../audio.ts";
import {
  utterance,
  type BothLangs,
  type EngineSink,
  type EngineStartOpts,
  type TranslationEngine,
} from "../engine.ts";
import { currentGeminiModel } from "../models.ts";
import { otherLang, type Lang } from "../shared/board-event.ts";

const DEDUPE_MS = 2500;
/**
 * Lock one Maestra-style *paragraph* (many sentences), not each sentence.
 * Desk shows a live draft until a real pause (or a hard length/time ceiling).
 * Do NOT seal on every `.?!` — that splits paragraphs into sentence crumbs.
 */
const SETTLE_MS = 2800;
/** Hard ceiling while someone keeps talking without a clear stop. */
const FORCE_MS = 12000;
const FORCE_CHARS = 480;
/** Don't time-force tiny mid-thought scraps. */
const MIN_FORCE_CHARS = 100;
/** Don't flood WS with draft frames. */
const DRAFT_MIN_MS = 120;
const LATIN_LETTER = /[A-Za-z]/;
const THAI_CHAR = /[\u0E00-\u0E7F]/;
/** Sentence or clause punctuation that a following Latin word must not touch. */
const CLAUSE_END = /[.,!?;:]/;

/** One live paragraph: input transcript (source) and output transcript (target). */
type Paragraph = {
  inputBuf: string;
  outputBuf: string;
  startedAt: number;
};

let activeStop: (() => Promise<void>) | undefined;

/**
 * Append one streamed transcript delta. Gemini sends deltas that carry their
 * own spacing: English pieces arrive space-prefixed (" what does that"), Thai
 * pieces unspaced ("ต้อนรับทุกท่าน"). Keep that spacing. Add a space only where
 * a Latin word would touch clause punctuation ("hello." + "hello") or Thai
 * ("เรื่อง" + "Machine learning"); never between two Thai pieces.
 */
function mergeTranscript(buf: string, next: string): string {
  if (buf.length === 0) return next.trimStart();
  const last = buf.slice(-1);
  const first = next.charAt(0);
  const gap =
    (LATIN_LETTER.test(first) && (CLAUSE_END.test(last) || THAI_CHAR.test(last))) ||
    (THAI_CHAR.test(first) && LATIN_LETTER.test(last))
      ? " "
      : "";
  return `${buf}${gap}${next}`.replace(/\s+/g, " ");
}

function clear(paragraph: Paragraph): void {
  paragraph.inputBuf = "";
  paragraph.outputBuf = "";
  paragraph.startedAt = 0;
}

function shouldForceSeal(paragraph: Paragraph): boolean {
  const input = paragraph.inputBuf.trim();
  const output = paragraph.outputBuf.trim();
  if (input.length === 0 || output.length === 0) return false;
  // Paragraph-sized only: length ceiling or long continuous speech.
  // Sentence punctuation is ignored here so several sentences stay in one draft.
  if (input.length >= FORCE_CHARS || output.length >= FORCE_CHARS) return true;
  const age = paragraph.startedAt > 0 ? Date.now() - paragraph.startedAt : 0;
  return (
    age >= FORCE_MS &&
    (input.length >= MIN_FORCE_CHARS || output.length >= MIN_FORCE_CHARS)
  );
}

export const geminiEngine: TranslationEngine = {
  async start(sink: EngineSink, opts?: EngineStartOpts) {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required for ENGINE=gemini");
    }

    // One session in the FOH direction, like Azure. Two sessions on the same
    // audio put mislabeled text (English heard as Vietnamese) in the caption panes.
    const source = opts?.source ?? "en";
    const target = otherLang(source);
    const phrases = opts?.phrases ?? [];
    const model = currentGeminiModel();
    const ai = new GoogleGenAI({ apiKey });
    let pcm: PcmStream | undefined;
    let stopped = false;
    let lastEmit = { en: "", th: "", at: 0 };
    let lastDraft = { en: "", th: "", at: 0 };
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const paragraph: Paragraph = { inputBuf: "", outputBuf: "", startedAt: 0 };

    /** Input transcript is the source language, output transcript the target. */
    const textOf = (): BothLangs | null => {
      const input = paragraph.inputBuf.trim();
      const output = paragraph.outputBuf.trim();
      if (input.length === 0 || output.length === 0) return null;
      return source === "en"
        ? { en: input, th: output }
        : { en: output, th: input };
    };

    const publishDraft = () => {
      if (!sink.draft) return;
      const text = textOf();
      if (!text) return;
      const now = Date.now();
      if (text.en === lastDraft.en && text.th === lastDraft.th) return;
      if (now - lastDraft.at < DRAFT_MIN_MS) return;
      lastDraft = { ...text, at: now };
      try {
        sink.draft(text);
      } catch (err) {
        console.error(
          "gemini skipped draft:",
          err instanceof Error ? err.message : err,
        );
      }
    };

    const seal = () => {
      const text = textOf();
      // A pause with one side empty: speech in the target language (echo off
      // keeps it silent) or noise. Drop it so it can't prefix the next paragraph.
      if (!text) {
        clear(paragraph);
        return;
      }
      const now = Date.now();
      if (
        text.en === lastEmit.en &&
        text.th === lastEmit.th &&
        now - lastEmit.at < DEDUPE_MS
      ) {
        clear(paragraph);
        return;
      }
      try {
        sink.final(utterance(source, text));
        lastEmit = { ...text, at: now };
        lastDraft = { en: "", th: "", at: 0 };
        console.log(
          `gemini block ${source}: en=${JSON.stringify(text.en)} th=${JSON.stringify(text.th)}`,
        );
      } catch (err) {
        console.error(
          "gemini skipped utterance:",
          err instanceof Error ? err.message : err,
        );
      }
      clear(paragraph);
    };

    const session = await ai.live.connect({
      model,
      config: {
        responseModalities: [Modality.AUDIO],
        // No languageCodes: scripts/bench-gemini.mts measured the hint as ignored
        // (accented English still came back tagged "th" with languageCodes ["en"]).
        inputAudioTranscription:
          phrases.length > 0 ? { customVocabulary: [...phrases] } : {},
        outputAudioTranscription: {},
        translationConfig: {
          targetLanguageCode: target,
          // Stay silent on speech already in the target language.
          echoTargetLanguage: false,
        },
      },
      callbacks: {
        onopen: () => {
          console.log(`gemini ${model} ${source}→${target} session open`);
        },
        onmessage: (message) => {
          const content = message.serverContent;
          if (!content) return;
          // A piece heard as the target language gets no translation (echo off),
          // so it stays out of the source pane too: no Thai script under English.
          const heard = content.inputTranscription;
          const heardAsTarget =
            heard?.languageCode?.toLowerCase().split("-")[0] === target;
          const input = heardAsTarget ? undefined : heard?.text;
          const output = content.outputTranscription?.text;
          if (!input && !output) return;

          if (paragraph.inputBuf.length === 0 && paragraph.outputBuf.length === 0) {
            paragraph.startedAt = Date.now();
          }
          if (input) paragraph.inputBuf = mergeTranscript(paragraph.inputBuf, input);
          if (output) paragraph.outputBuf = mergeTranscript(paragraph.outputBuf, output);

          if (process.env.GEMINI_DEBUG === "1") {
            console.log(
              `gemini ${source}→${target} in=${JSON.stringify(paragraph.inputBuf)} out=${JSON.stringify(paragraph.outputBuf)}`,
            );
          }

          publishDraft();
          if (settleTimer) clearTimeout(settleTimer);
          settleTimer = undefined;
          if (shouldForceSeal(paragraph)) {
            seal();
            return;
          }
          settleTimer = setTimeout(() => {
            settleTimer = undefined;
            seal();
          }, SETTLE_MS);
        },
        onerror: (e) => {
          console.error(`gemini ${model} session error:`, e.message);
        },
        onclose: (e) => {
          if (!stopped) console.error(`gemini ${model} session closed:`, e.reason);
        },
      },
    });

    try {
      pcm = readPcm();
    } catch (err) {
      session.close();
      throw err;
    }
    console.log(
      `gemini capture started model=${model} ${source}→${target} vocabulary=${phrases.length} device=${process.env.AUDIO_DEVICE?.trim() || "0"}`,
    );

    activeStop = async () => {
      stopped = true;
      if (settleTimer) clearTimeout(settleTimer);
      await pcm?.stop();
      try {
        session.close();
      } catch {
        /* ignore */
      }
      activeStop = undefined;
    };

    void (async () => {
      // Keep send rate ≈ realtime (same as official translate.py).
      const start = Date.now();
      let sentBytes = 0;
      try {
        for await (const chunk of pcm!) {
          if (stopped) break;
          session.sendRealtimeInput({
            audio: {
              data: Buffer.from(chunk).toString("base64"),
              mimeType: "audio/pcm;rate=16000",
            },
          });
          sentBytes += chunk.byteLength;
          const expectedMs = (sentBytes / 32000) * 1000;
          const ahead = expectedMs - (Date.now() - start);
          if (ahead > 20) {
            await new Promise((r) => setTimeout(r, ahead));
          }
        }
      } catch (err) {
        if (!stopped) {
          console.error(
            "gemini audio pump failed:",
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
