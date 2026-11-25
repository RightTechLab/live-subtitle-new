import type { Lang } from "./shared/board-event.ts";
import { LANGS, ProtocolError } from "./shared/board-event.ts";

export type BothLangs = Readonly<{ [L in Lang]: string }>;

export type Utterance = Readonly<{
  source: Lang;
  text: BothLangs;
}>;

export type FinalSink = (utterance: Utterance) => void;
export type DraftSink = (text: BothLangs) => void;

export type EngineSink = {
  final: FinalSink;
  /** Live open paragraph while still speaking (optional). */
  draft?: DraftSink;
};

/**
 * How long a pause Azure waits for before it seals a block. `short` sets
 * Speech_SegmentationSilenceTimeoutMs to 300; `normal` keeps the SDK default.
 * Gemini ignores it.
 */
export type PauseLength = "normal" | "short";

export function isPauseLength(value: unknown): value is PauseLength {
  return value === "normal" || value === "short";
}

/** FOH direction → fixed engine source (auto-detect mislabels languages; Azure LID has no interim translations). */
export type EngineStartOpts = {
  source?: Lang;
  /** Phrase list for `source` only (names, sponsors, jargon). Both engines bias recognition to it. */
  phrases?: readonly string[];
  pauseLength?: PauseLength;
  /** Azure only: cut long speech at a pause (force-seal). Defaults to true. */
  forceSeal?: boolean;
};

export type TranslationEngine = {
  start(sink: EngineSink, opts?: EngineStartOpts): Promise<void>;
  stop(): Promise<void>;
};

export function utterance(source: Lang, text: Record<Lang, string>): Utterance {
  if (source !== "en" && source !== "th") {
    throw new ProtocolError("source must be en or th");
  }
  const lines = {} as { en: string; th: string };
  for (const lang of LANGS) {
    const value = text[lang]?.trim() ?? "";
    if (value.length === 0) {
      throw new ProtocolError(`utterance text.${lang} must be non-empty`);
    }
    lines[lang] = value;
  }
  return Object.freeze({ source, text: Object.freeze(lines) });
}
