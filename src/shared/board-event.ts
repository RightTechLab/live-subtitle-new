export const LANGS = ["en", "th"] as const;
export type Lang = (typeof LANGS)[number];

export const PHASES = ["fixture", "live", "down"] as const;
export type Phase = (typeof PHASES)[number];

export type Card = Readonly<{
  seq: number;
  text: string;
}>;

export type Board = Readonly<{
  lang: Lang;
  phase: Phase;
  cards: readonly Card[];
}>;

export type BoardEvent =
  | {
      readonly kind: "block";
      readonly seq: number;
      readonly source: Lang;
      readonly text: Readonly<Record<Lang, string>>;
    }
  | {
      /** Live open paragraph (Maestra-style). null clears it. */
      readonly kind: "draft";
      readonly text: Readonly<Record<Lang, string>> | null;
    }
  | {
      readonly kind: "status";
      readonly phase: Phase;
    }
  | {
      /** Mic input RMS, 0..1, for the desk meter. Stage boards ignore this. */
      readonly kind: "level";
      readonly level: number;
    };

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

export function isLang(value: unknown): value is Lang {
  return value === "en" || value === "th";
}

export function isPhase(value: unknown): value is Phase {
  return value === "fixture" || value === "live" || value === "down";
}

export function parseLang(value: string | null | undefined): Lang | null {
  if (value === "en" || value === "th") return value;
  return null;
}

export function otherLang(lang: Lang): Lang {
  return lang === "en" ? "th" : "en";
}

export function readLang(search: string): Lang {
  const lang = parseLang(new URLSearchParams(search).get("lang"));
  if (!lang) {
    throw new ProtocolError("Open /board?lang=en or /board?lang=th");
  }
  return lang;
}

function nonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ProtocolError(`${label} must be non-empty`);
  }
  return trimmed;
}

export function emptyBoard(lang: Lang): Board {
  return { lang, phase: "down", cards: [] };
}

export function seal(args: {
  seq: number;
  source: Lang;
  text: Readonly<Record<Lang, string>>;
}): BoardEvent {
  if (!Number.isInteger(args.seq) || args.seq < 1) {
    throw new ProtocolError("seq must be an integer >= 1");
  }
  if (!isLang(args.source)) {
    throw new ProtocolError("source must be en or th");
  }
  const text = {
    en: nonEmpty(args.text.en, "text.en"),
    th: nonEmpty(args.text.th, "text.th"),
  };
  return {
    kind: "block",
    seq: args.seq,
    source: args.source,
    text,
  };
}

export function status(phase: Phase): BoardEvent {
  if (!isPhase(phase)) {
    throw new ProtocolError("phase must be fixture, live, or down");
  }
  return { kind: "status", phase };
}

/** Open (still growing) bilingual paragraph for the desk. Stage boards ignore this. */
export function draft(
  text: Readonly<Record<Lang, string>> | null,
): BoardEvent {
  if (text === null) {
    return { kind: "draft", text: null };
  }
  return {
    kind: "draft",
    text: {
      en: nonEmpty(text.en, "text.en"),
      th: nonEmpty(text.th, "text.th"),
    },
  };
}

/** Mic input level for the desk meter. Stage boards ignore this. */
export function level(value: number): BoardEvent {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new ProtocolError("level must be a number in 0..1");
  }
  return { kind: "level", level: value };
}

export function apply(board: Board, event: BoardEvent): Board {
  if (event.kind === "status") {
    if (board.phase === event.phase) return board;
    return { ...board, phase: event.phase };
  }

  // Stage boards stay locked-finals only (no live draft flicker, no meter).
  if (event.kind === "draft" || event.kind === "level") {
    return board;
  }

  const last = board.cards.at(-1)?.seq ?? 0;
  if (event.seq === last) return board;

  const card: Card = { seq: event.seq, text: event.text[board.lang] };
  if (event.seq < last) {
    return { ...board, cards: [card] };
  }
  return { ...board, cards: [...board.cards, card] };
}

type WireV1 =
  | {
      v: 1;
      kind: "block";
      seq: number;
      source: Lang;
      text: { en: string; th: string };
    }
  | {
      v: 1;
      kind: "draft";
      text: { en: string; th: string } | null;
    }
  | {
      v: 1;
      kind: "status";
      phase: Phase;
    }
  | {
      v: 1;
      kind: "level";
      level: number;
    };

function toWire(event: BoardEvent): WireV1 {
  switch (event.kind) {
    case "block":
      return {
        v: 1,
        kind: "block",
        seq: event.seq,
        source: event.source,
        text: { en: event.text.en, th: event.text.th },
      };
    case "draft":
      return {
        v: 1,
        kind: "draft",
        text: event.text ? { en: event.text.en, th: event.text.th } : null,
      };
    case "status":
      return { v: 1, kind: "status", phase: event.phase };
    case "level":
      return { v: 1, kind: "level", level: event.level };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}

export function encode(event: BoardEvent): string {
  return JSON.stringify(toWire(event));
}

export function decode(raw: unknown): BoardEvent {
  if (typeof raw !== "string") {
    throw new ProtocolError("wire payload must be a string");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProtocolError("wire payload is not JSON");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ProtocolError("wire payload must be an object");
  }

  const record = parsed as Record<string, unknown>;
  if (record.v !== 1) {
    throw new ProtocolError("unsupported wire version");
  }

  if (record.kind === "status") {
    if (!isPhase(record.phase)) {
      throw new ProtocolError("status.phase is invalid");
    }
    return status(record.phase);
  }

  if (record.kind === "block") {
    if (!isLang(record.source)) {
      throw new ProtocolError("block.source is invalid");
    }
    if (typeof record.seq !== "number") {
      throw new ProtocolError("block.seq is invalid");
    }
    const text = record.text;
    if (typeof text !== "object" || text === null || Array.isArray(text)) {
      throw new ProtocolError("block.text is invalid");
    }
    const lines = text as Record<string, unknown>;
    if (typeof lines.en !== "string" || typeof lines.th !== "string") {
      throw new ProtocolError("block.text must include en and th strings");
    }
    return seal({
      seq: record.seq,
      source: record.source,
      text: { en: lines.en, th: lines.th },
    });
  }

  if (record.kind === "draft") {
    if (record.text === null) {
      return draft(null);
    }
    const text = record.text;
    if (typeof text !== "object" || text === null || Array.isArray(text)) {
      throw new ProtocolError("draft.text is invalid");
    }
    const lines = text as Record<string, unknown>;
    if (typeof lines.en !== "string" || typeof lines.th !== "string") {
      throw new ProtocolError("draft.text must include en and th strings");
    }
    return draft({ en: lines.en, th: lines.th });
  }

  if (record.kind === "level") {
    if (typeof record.level !== "number") {
      throw new ProtocolError("level.level is invalid");
    }
    return level(record.level);
  }

  throw new ProtocolError("unknown wire kind");
}
