import { GoogleGenAI, Modality, type Session } from "@google/genai";
import { readPcm, type PcmStream } from "../audio.ts";
import {
  utterance,
  type EngineSink,
  type EngineStartOpts,
  type TranslationEngine,
} from "../engine.ts";
import { currentGeminiModel } from "../models.ts";
import type { Lang } from "../shared/board-event.ts";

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

type Direction = {
  target: Lang;
  session: Session;
  inputBuf: string;
  outputBuf: string;
  inputLang: Lang | null;
  outputLang: Lang | null;
  phraseStartedAt: number;
  settleTimer: ReturnType<typeof setTimeout> | undefined;
};

let activeStop: (() => Promise<void>) | undefined;

function asLang(code: string | undefined): Lang | null {
  if (!code) return null;
  const base = code.toLowerCase().split("-")[0];
  if (base === "en") return "en";
  if (base === "th") return "th";
  return null;
}

function otherLang(lang: Lang): Lang {
  return lang === "en" ? "th" : "en";
}

function glueLatin(left: string, right: string): string {
  if (
    right.length > 0 &&
    LATIN_LETTER.test(left.slice(-1)) &&
    LATIN_LETTER.test(right[0]!)
  ) {
    return `${left} ${right}`;
  }
  return `${left}${right}`;
}

function mergeTranscript(buf: string, next: string): string {
  const piece = next.trim();
  if (piece.length === 0) return buf;
  if (buf.length === 0) return piece;
  if (piece.startsWith(buf)) return piece;
  if (buf.startsWith(piece)) return buf;
  const max = Math.min(buf.length, piece.length);
  for (let n = max; n > 0; n -= 1) {
    if (!buf.endsWith(piece.slice(0, n))) continue;
    // "talk" + "talkfor…" overlap must become "talk for…", not "talkfor…".
    return glueLatin(buf, piece.slice(n)).replace(/\s+/g, " ").trim();
  }
  // Streaming fragments are usually space-prefixed already (" began as…").
  if (
    /^\s/.test(next) ||
    /[([{“"']$/.test(buf) ||
    /^[,.;:!?)\]}”"']/.test(piece)
  ) {
    return glueLatin(buf, piece).replace(/\s+/g, " ").trim();
  }
  return `${buf} ${piece}`.replace(/\s+/g, " ").trim();
}

function languageCodeOf(value: object): string | undefined {
  if (!("languageCode" in value)) return undefined;
  const code = (value as { languageCode?: unknown }).languageCode;
  return typeof code === "string" ? code : undefined;
}

function pairForBoard(dir: Direction): {
  source: Lang;
  text: { en: string; th: string };
} | null {
  const input = dir.inputBuf.trim();
  const output = dir.outputBuf.trim();
  if (input.length === 0 || output.length === 0) return null;
  if (input === output) return null;

  const source = dir.inputLang ?? otherLang(dir.target);
  const target = dir.outputLang ?? dir.target;

  if (source === "en" && target === "th") {
    return { source: "en", text: { en: input, th: output } };
  }
  if (source === "th" && target === "en") {
    return { source: "th", text: { en: output, th: input } };
  }
  if (source === target) return null;

  return {
    source: otherLang(dir.target),
    text:
      dir.target === "th"
        ? { en: input, th: output }
        : { en: output, th: input },
  };
}

function clearBuffers(dir: Direction): void {
  dir.inputBuf = "";
  dir.outputBuf = "";
  dir.inputLang = null;
  dir.outputLang = null;
  dir.phraseStartedAt = 0;
}

function shouldForceSeal(dir: Direction): boolean {
  const input = dir.inputBuf.trim();
  const output = dir.outputBuf.trim();
  if (input.length === 0 || output.length === 0) return false;
  // Paragraph-sized only: length ceiling or long continuous speech.
  // Sentence punctuation is ignored here so several sentences stay in one draft.
  if (input.length >= FORCE_CHARS || output.length >= FORCE_CHARS) return true;
  const age =
    dir.phraseStartedAt > 0 ? Date.now() - dir.phraseStartedAt : 0;
  if (
    age >= FORCE_MS &&
    (input.length >= MIN_FORCE_CHARS || output.length >= MIN_FORCE_CHARS)
  ) {
    return true;
  }
  return false;
}

async function connectDirection(
  ai: GoogleGenAI,
  target: Lang,
  onSeal: (dir: Direction) => void,
  isRunning: () => boolean,
  onChange?: (dir: Direction) => void,
): Promise<Direction> {
  const dir: Partial<Direction> & {
    target: Lang;
    inputBuf: string;
    outputBuf: string;
    inputLang: Lang | null;
    outputLang: Lang | null;
    phraseStartedAt: number;
    settleTimer: ReturnType<typeof setTimeout> | undefined;
  } = {
    target,
    inputBuf: "",
    outputBuf: "",
    inputLang: null,
    outputLang: null,
    phraseStartedAt: 0,
    settleTimer: undefined,
  };

  const scheduleSettle = () => {
    if (dir.settleTimer) clearTimeout(dir.settleTimer);
    dir.settleTimer = setTimeout(() => {
      dir.settleTimer = undefined;
      if (dir.session) onSeal(dir as Direction);
    }, SETTLE_MS);
  };

  const model = currentGeminiModel();
  const session = await ai.live.connect({
    model,
    config: {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      translationConfig: {
        targetLanguageCode: target,
        // Match Live Translate docs / official translate.py example.
        echoTargetLanguage: true,
      },
    },
    callbacks: {
      onopen: () => {
        console.log(`gemini ${model} →${target} session open`);
      },
      onmessage: (message) => {
        const content = message.serverContent;
        if (!content) {
          if (message.setupComplete) {
            console.log(`gemini ${model} →${target} setup complete`);
          }
          return;
        }

        let changed = false;

        const input = content.inputTranscription;
        if (input?.text) {
          if (dir.inputBuf.length === 0 && dir.outputBuf.length === 0) {
            dir.phraseStartedAt = Date.now();
          }
          dir.inputBuf = mergeTranscript(dir.inputBuf, input.text);
          const coded = asLang(languageCodeOf(input));
          if (coded) dir.inputLang = coded;
          changed = true;
        }

        const output = content.outputTranscription;
        if (output?.text) {
          if (dir.inputBuf.length === 0 && dir.outputBuf.length === 0) {
            dir.phraseStartedAt = Date.now();
          }
          dir.outputBuf = mergeTranscript(dir.outputBuf, output.text);
          const coded = asLang(languageCodeOf(output));
          if (coded) dir.outputLang = coded;
          changed = true;
        }

        if (!changed) return;

        if (process.env.GEMINI_DEBUG === "1") {
          console.log(
            `gemini ${target} in=${JSON.stringify(dir.inputBuf)} out=${JSON.stringify(dir.outputBuf)}`,
          );
        }

        onChange?.(dir as Direction);

        if (shouldForceSeal(dir as Direction)) {
          if (dir.settleTimer) {
            clearTimeout(dir.settleTimer);
            dir.settleTimer = undefined;
          }
          onSeal(dir as Direction);
          return;
        }

        scheduleSettle();
      },
      onerror: (e) => {
        console.error(`gemini ${model} →${target} session error:`, e.message);
      },
      onclose: (e) => {
        if (isRunning()) {
          console.error(`gemini ${model} →${target} session closed:`, e.reason);
        }
      },
    },
  });

  dir.session = session;
  return dir as Direction;
}

export const geminiEngine: TranslationEngine = {
  async start(sink: EngineSink, _opts?: EngineStartOpts) {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required for ENGINE=gemini");
    }

    const ai = new GoogleGenAI({ apiKey });
    let pcm: PcmStream | undefined;
    let stopped = false;
    let lastEmit = { en: "", th: "", at: 0 };
    let lastDraft = { en: "", th: "", at: 0 };
    const directions: Direction[] = [];
    const isRunning = () => !stopped;

    const publishDraft = (dir: Direction) => {
      if (!sink.draft) return;
      const pair = pairForBoard(dir);
      if (!pair) return;
      const now = Date.now();
      if (
        pair.text.en === lastDraft.en &&
        pair.text.th === lastDraft.th
      ) {
        return;
      }
      if (now - lastDraft.at < DRAFT_MIN_MS) return;
      lastDraft = { en: pair.text.en, th: pair.text.th, at: now };
      try {
        sink.draft(pair.text);
      } catch (err) {
        console.error(
          "gemini skipped draft:",
          err instanceof Error ? err.message : err,
        );
      }
    };

    const flush = (dir: Direction) => {
      const pair = pairForBoard(dir);
      if (!pair) {
        if (
          dir.inputBuf.trim().length > 0 &&
          dir.outputBuf.trim().length > 0 &&
          dir.inputBuf.trim() === dir.outputBuf.trim()
        ) {
          clearBuffers(dir);
        }
        return;
      }

      const now = Date.now();
      if (
        pair.text.en === lastEmit.en &&
        pair.text.th === lastEmit.th &&
        now - lastEmit.at < DEDUPE_MS
      ) {
        clearBuffers(dir);
        return;
      }

      try {
        sink.final(utterance(pair.source, pair.text));
        lastEmit = { en: pair.text.en, th: pair.text.th, at: now };
        lastDraft = { en: "", th: "", at: 0 };
        console.log(
          `gemini block ${pair.source}: en=${JSON.stringify(pair.text.en)} th=${JSON.stringify(pair.text.th)}`,
        );
      } catch (err) {
        console.error(
          "gemini skipped utterance:",
          err instanceof Error ? err.message : err,
        );
      }
      clearBuffers(dir);
    };

    try {
      directions.push(
        await connectDirection(ai, "th", flush, isRunning, publishDraft),
        await connectDirection(ai, "en", flush, isRunning, publishDraft),
      );
    } catch (err) {
      for (const dir of directions) {
        try {
          dir.session.close();
        } catch {
          /* ignore */
        }
      }
      throw err;
    }

    pcm = readPcm();
    console.log(
      `gemini capture started model=${currentGeminiModel()} device=${process.env.AUDIO_DEVICE?.trim() || "0"}`,
    );

    activeStop = async () => {
      stopped = true;
      for (const dir of directions) {
        if (dir.settleTimer) clearTimeout(dir.settleTimer);
      }
      await pcm?.stop();
      for (const dir of directions) {
        try {
          dir.session.close();
        } catch {
          /* ignore */
        }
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
          const data = Buffer.from(chunk).toString("base64");
          for (const dir of directions) {
            dir.session.sendRealtimeInput({
              audio: {
                data,
                mimeType: "audio/pcm;rate=16000",
              },
            });
          }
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
