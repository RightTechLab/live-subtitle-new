/**
 * Counts Names & terms candidates across YouTube json3 auto-captions so a
 * person can curate a phrase list from frequencies instead of guesses.
 *
 *   tsx scripts/mine-terms.mts <captionsDir> <outDir> [seeds.txt]
 *
 * Writes TSVs (term, count, videos) sorted by count:
 * - latin-in-th.tsv  Latin words and bigrams inside Thai (th-orig) captions:
 *                    the English jargon Thai speakers use mid-sentence.
 * - en-words.tsv     words and bigrams in English (en-orig) captions.
 * - th-ngrams.tsv    2- and 3-token Thai runs (YouTube splits Thai into
 *                    syllable-ish tokens), to spot transliterations.
 * - seeds.tsv        each seed term (one per line) matched case- and
 *                    space-insensitively against every caption file.
 */
import fs from "node:fs";
import path from "node:path";
import { readTokens } from "./yt-captions.mts";

const [captionsDir, outDir, seedsFile] = process.argv.slice(2);
if (!captionsDir || !outDir) throw new Error("usage: mine-terms.mts <captionsDir> <outDir> [seeds.txt]");
fs.mkdirSync(outDir, { recursive: true });

type Tally = Map<string, { count: number; videos: Set<string> }>;
const bump = (tally: Tally, term: string, video: string, by = 1) => {
  const row = tally.get(term) ?? { count: 0, videos: new Set<string>() };
  row.count += by;
  row.videos.add(video);
  tally.set(term, row);
};
const write = (name: string, tally: Tally, min = 2) => {
  const rows = [...tally]
    .filter(([, r]) => r.count >= min)
    .sort((a, b) => b[1].count - a[1].count)
    .map(([term, r]) => `${term}\t${r.count}\t${r.videos.size}`);
  fs.writeFileSync(path.join(outDir, name), `term\tcount\tvideos\n${rows.join("\n")}\n`);
  console.log(`${name}: ${rows.length} rows`);
};

const latinInTh: Tally = new Map();
const enWords: Tally = new Map();
const thNgrams: Tally = new Map();
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, "");
const fullText = new Map<string, string>();

const files = fs.readdirSync(captionsDir).filter((f) => /\.(th|en)-orig\.json3$/.test(f));
for (const file of files) {
  const video = file.split(".")[0]!;
  const isThai = file.includes(".th-orig.");
  const tokens = readTokens(path.join(captionsDir, file)).map((t) => t.text.trim());
  fullText.set(file, squash(tokens.join("")));
  const isLatin = (t: string | undefined) => t !== undefined && /^[A-Za-z][A-Za-z'-]*$/.test(t);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const next = tokens[i + 1];
    if (isThai) {
      if (isLatin(t)) {
        bump(latinInTh, t.toLowerCase(), video);
        if (isLatin(next)) bump(latinInTh, `${t} ${next}`.toLowerCase(), video);
      } else if (/^[฀-๿]+$/.test(t)) {
        const run = [t];
        for (let k = 1; k <= 2 && /^[฀-๿]+$/.test(tokens[i + k] ?? ""); k++) {
          run.push(tokens[i + k]!);
          bump(thNgrams, run.join(""), video);
        }
      }
    } else if (isLatin(t)) {
      bump(enWords, t.toLowerCase(), video);
      if (isLatin(next)) bump(enWords, `${t} ${next}`.toLowerCase(), video);
    }
  }
}
console.log(`${files.length} caption files`);
write("latin-in-th.tsv", latinInTh);
write("en-words.tsv", enWords);
write("th-ngrams.tsv", thNgrams, 5);

if (seedsFile) {
  const seeds: Tally = new Map();
  const terms = fs.readFileSync(seedsFile, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
  for (const term of terms) {
    seeds.set(term, { count: 0, videos: new Set() });
    const needle = squash(term);
    for (const [file, text] of fullText) {
      const hits = text.split(needle).length - 1;
      if (hits > 0) bump(seeds, term, file.split(".")[0]!, hits);
    }
  }
  write("seeds.tsv", seeds, 0);
}
