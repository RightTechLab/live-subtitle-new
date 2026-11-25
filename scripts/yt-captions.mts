/**
 * YouTube json3 auto-caption helpers (yt-dlp --write-auto-subs --sub-format json3).
 * Captions are YouTube ASR, not ground truth: use them to compare configs
 * against each other, never as an absolute accuracy number.
 *
 *   tsx scripts/yt-captions.mts window <file.json3> <startS> <endS>   # reference text
 *   tsx scripts/yt-captions.mts density <file.json3> [windowS=120]     # TSV per window
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";

/** One caption token with its absolute start time. */
export type Token = { ms: number; text: string };

type Json3 = {
  events?: { tStartMs?: number; segs?: { utf8?: string; tOffsetMs?: number }[] }[];
};

export function readTokens(file: string): Token[] {
  const json: Json3 = JSON.parse(fs.readFileSync(file, "utf8"));
  const tokens: Token[] = [];
  for (const event of json.events ?? []) {
    let first = true;
    for (const seg of event.segs ?? []) {
      const text = seg.utf8 ?? "";
      if (text.trim() === "" || /^\[.*\]$/.test(text.trim())) continue; // "\n", "[เพลง]", "[Music]"
      // A caption line's first word carries no leading space; add one so lines don't glue.
      tokens.push({ ms: (event.tStartMs ?? 0) + (seg.tOffsetMs ?? 0), text: first ? ` ${text}` : text });
      first = false;
    }
  }
  return tokens;
}

/** Joined caption text whose token start times fall in [startS, endS). */
export function windowText(tokens: readonly Token[], startS: number, endS: number): string {
  return tokens
    .filter((t) => t.ms >= startS * 1000 && t.ms < endS * 1000)
    .map((t) => t.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
  const [cmd, file, a, b] = process.argv.slice(2);
  if (!file) throw new Error("usage: window|density <file.json3> ...");
  const tokens = readTokens(file);
  if (cmd === "window") {
    console.log(windowText(tokens, Number(a), Number(b)));
  } else if (cmd === "density") {
    const win = Number(a ?? 120);
    const last = tokens.at(-1)?.ms ?? 0;
    // latinWords: English jargon count in a Thai window (Thai is not space-split).
    console.log("startS\tchars\tlatinWords");
    for (let s = 0; s * 1000 < last; s += win) {
      const text = windowText(tokens, s, s + win);
      const chars = text.replace(/\s+/g, "").length;
      const latin = text.match(/[A-Za-z]+/g)?.length ?? 0;
      console.log(`${s}\t${chars}\t${latin}`);
    }
  } else {
    throw new Error(`unknown command ${cmd}`);
  }
}
