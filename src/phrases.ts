import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Lang } from "./shared/board-event.ts";

/** Phrase list per source language: speaker names, sponsors, jargon. */
export type PhraseLists = Readonly<Record<Lang, readonly string[]>>;

export const PHRASES_FILE = path.resolve(process.cwd(), "phrases.json");

const MAX_PHRASES = 500;
const MAX_PHRASE_CHARS = 200;

const EMPTY: PhraseLists = { en: [], th: [] };

function badRequest(message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = 400;
  return err;
}

function parseList(value: unknown, lang: Lang): readonly string[] {
  if (
    !Array.isArray(value) ||
    !value.every((entry): entry is string => typeof entry === "string")
  ) {
    throw badRequest(`${lang} must be an array of strings`);
  }
  const phrases = new Set<string>();
  for (const entry of value) {
    if (phrases.size === MAX_PHRASES) break;
    const phrase = entry.trim().slice(0, MAX_PHRASE_CHARS).trim();
    if (phrase.length > 0) phrases.add(phrase);
  }
  return [...phrases];
}

/** The one parser for phrase lists from the network or disk. */
export function parsePhraseLists(raw: unknown): PhraseLists {
  if (typeof raw !== "object" || raw === null || !("en" in raw) || !("th" in raw)) {
    throw badRequest("phrases must be an object with en and th arrays");
  }
  return { en: parseList(raw.en, "en"), th: parseList(raw.th, "th") };
}

export function loadPhraseLists(file: string): PhraseLists {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return EMPTY;
    throw err;
  }
  try {
    return parsePhraseLists(JSON.parse(text));
  } catch (err) {
    console.warn(
      `ignoring ${file} (${err instanceof Error ? err.message : String(err)})`,
    );
    return EMPTY;
  }
}

/** Write-then-rename so a crash mid-save never leaves a torn file. */
export async function savePhraseLists(
  file: string,
  lists: PhraseLists,
): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(lists, null, 2)}\n`, "utf8");
  await rename(tmp, file);
}
