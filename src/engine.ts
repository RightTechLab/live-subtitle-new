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

/** FOH direction → fixed Azure source (multilingual LID has no interim translations). */
export type EngineStartOpts = {
  source?: Lang;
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
