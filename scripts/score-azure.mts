/**
 * Scores scripts/bench-azure.mts event files against YouTube-caption references.
 *
 *   tsx scripts/score-azure.mts <runsDir> <clips.tsv> <refsDir> [terms.tsv] > scores.tsv
 *
 * runsDir/<run>/<clip>.json  one bench-azure output per clip; <run> names the
 *                            config and repeat, e.g. base-1, base+phrases-1.
 * clips.tsv                  header row, then clip, video, startS, lang, why.
 * refsDir/<clip>.txt         caption text inside the clip window.
 * terms.tsv                  lang, term, correct spellings (a|b), reference-only
 *                            variants (YouTube misspellings, counted in the reference
 *                            but not accepted from Azure). Lines starting # are skipped.
 *
 * termHit: for listed terms found in the reference, the share Azure spelled
 * correctly (any accepted spelling, Thai or Latin script for th).
 * srcER is ASR-vs-ASR (YouTube captions are not ground truth): compare configs
 * with it, never quote it as accuracy. Words for en, characters for th, after
 * every listed term is replaced by one placeholder on both sides, so a Thai-script
 * vs Latin-script spelling of the same term is not counted as an error.
 * Prints one row per run x clip, then one pooled row per run (clip = ALL).
 * Also writes <runsDir>/<run>/<clip>.blocks.txt for reading translations.
 */
import fs from "node:fs";
import path from "node:path";

type Lang = "en" | "th";
type Event = { kind: "draft" | "final"; wallMs: number; offsetMs: number; durationMs: number; text: string; tr: string };
type RunFile = { config: string; lang: Lang; audioSeconds: number; status: string; errors: string[]; events: Event[] };
type TermGroup = { lang: Lang; correct: string[]; refOnly: string[] };

const [runsDir, clipsFile, refsDir, termsFile] = process.argv.slice(2);
if (!runsDir || !clipsFile || !refsDir) throw new Error("usage: score-azure.mts <runsDir> <clips.tsv> <refsDir> [terms.tsv]");

const clips = fs.readFileSync(clipsFile, "utf8").trim().split("\n").slice(1).map((line) => {
  const [clip, video, startS, lang] = line.split("\t");
  return { clip: clip!, video: video!, startS: Number(startS), lang: lang === "th" ? "th" : "en" } as const;
});
const terms: TermGroup[] = termsFile
  ? fs.readFileSync(termsFile, "utf8").trim().split("\n").filter((l) => l && !l.startsWith("#")).map((line) => {
      const [lang, , correct, refOnly] = line.split("\t");
      const list = (cell: string | undefined) => (cell ?? "").split("|").map((x) => x.trim()).filter(Boolean);
      return { lang: lang === "th" ? "th" : "en", correct: list(correct), refOnly: list(refOnly) };
    })
  : [];

/** Hesitations YouTube transcribes and Azure drops; removed from both sides. */
const EN_FILLERS = new Set(["uh", "um", "uhm", "hmm", "mm", "ah", "er", "erm"]);
const units = (s: string, lang: Lang) => {
  const clean = s.toLowerCase().replace(/[\p{P}\p{S}]/gu, " ");
  return lang === "en"
    ? clean.split(/\s+/).filter((w) => w && !EN_FILLERS.has(w))
    : [...clean.replaceAll("เอ่อ", "").replace(/\s+/g, "")];
};
function editDistance(hyp: readonly string[], ref: readonly string[]): number {
  const d = Array.from({ length: ref.length + 1 }, (_, i) => i);
  for (let j = 1; j <= hyp.length; j++) {
    let diag = d[0]!;
    d[0] = j;
    for (let i = 1; i <= ref.length; i++) {
      const up = d[i]!;
      d[i] = Math.min(d[i]! + 1, d[i - 1]! + 1, diag + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return d[ref.length]!;
}
/** Lowercase, punctuation to spaces, and no spaces inside Thai runs (captions split Thai words). */
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, " ")
    .replace(/(?<=[\u0E00-\u0E7F])\s+(?=[\u0E00-\u0E7F])/g, "")
    .replace(/\s+/g, " ")
    .trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Latin spellings match whole words only ("ark" not in "market"); Thai spellings match anywhere. */
const spellingRe = (spelling: string) => {
  const body = normalize(spelling).split(" ").map(escape).join(" ");
  return /^[a-z0-9]/.test(body) ? new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, "g") : new RegExp(body, "g");
};
/**
 * Replaces every listed term with one placeholder per term and counts them.
 * Longest spellings go first so "hardware wallet" is not also a "wallet".
 */
function canonicalize(text: string, lang: Lang, side: "ref" | "hyp"): { text: string; counts: number[] } {
  const groups = terms.map((g, i) => ({ g, i })).filter(({ g }) => g.lang === lang);
  const counts = terms.map(() => 0);
  const spellings = groups
    .flatMap(({ g, i }) => (side === "ref" ? [...g.correct, ...g.refOnly] : g.correct).map((sp) => ({ sp, i })))
    .sort((a, b) => b.sp.length - a.sp.length);
  let out = normalize(text);
  for (const { sp, i } of spellings) {
    out = out.replace(spellingRe(sp), () => {
      counts[i]!++;
      return ` ${String.fromCharCode(0xe000 + i)} `;
    });
  }
  return { text: out, counts };
}
const pct = (xs: number[], p: number) => {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};

type Stats = {
  ed: number; refN: number; termHit: number; termRef: number; lags: number[]; startToSeal: number[]; firstDraft: number[];
  draftLag: number[]; srcRetract: number; trRetract: number; drafts: number; blocks: number[]; blockUnits: number[];
  finals: number; minutes: number; errors: number;
};
const empty = (): Stats => ({
  ed: 0, refN: 0, termHit: 0, termRef: 0, lags: [], startToSeal: [], firstDraft: [], draftLag: [], srcRetract: 0, trRetract: 0,
  drafts: 0, blocks: [], blockUnits: [], finals: 0, minutes: 0, errors: 0,
});
function merge(a: Stats, b: Stats): Stats {
  return {
    ed: a.ed + b.ed, refN: a.refN + b.refN, termHit: a.termHit + b.termHit, termRef: a.termRef + b.termRef,
    lags: [...a.lags, ...b.lags], startToSeal: [...a.startToSeal, ...b.startToSeal], firstDraft: [...a.firstDraft, ...b.firstDraft], draftLag: [...a.draftLag, ...b.draftLag],
    srcRetract: a.srcRetract + b.srcRetract, trRetract: a.trRetract + b.trRetract, drafts: a.drafts + b.drafts,
    blocks: [...a.blocks, ...b.blocks], blockUnits: [...a.blockUnits, ...b.blockUnits],
    finals: a.finals + b.finals, minutes: a.minutes + b.minutes, errors: a.errors + b.errors,
  };
}

function score(run: RunFile, ref: string, blocksOut: string): Stats {
  const finals = run.events.filter((e) => e.kind === "final");
  const drafts = run.events.filter((e) => e.kind === "draft");
  const hyp = finals.map((f) => f.text).join(" ");
  const s = empty();
  const refC = canonicalize(ref, run.lang, "ref");
  const hypC = canonicalize(hyp, run.lang, "hyp");
  const refU = units(refC.text, run.lang);
  s.ed = editDistance(units(hypC.text, run.lang), refU);
  s.refN = refU.length;
  refC.counts.forEach((inRef, i) => {
    s.termRef += inRef;
    s.termHit += Math.min(inRef, hypC.counts[i]!);
  });
  s.lags = finals.map((f) => f.wallMs - (f.offsetMs + f.durationMs));
  // How stale a block's first word is when the block lands on the stage boards.
  s.startToSeal = finals.map((f) => f.wallMs - f.offsetMs);
  s.blocks = finals.map((f) => f.durationMs / 1000);
  s.blockUnits = finals.map((f) => units(f.text, run.lang).length);
  s.finals = finals.length;
  s.drafts = drafts.length;
  s.draftLag = drafts.map((d) => d.wallMs - (d.offsetMs + d.durationMs));
  const firstByOffset = new Map<number, number>();
  for (const d of drafts) if (!firstByOffset.has(d.offsetMs)) firstByOffset.set(d.offsetMs, d.wallMs - d.offsetMs);
  s.firstDraft = [...firstByOffset.values()];
  let prev: Event | undefined;
  for (const e of run.events) {
    if (e.kind === "final") {
      prev = undefined;
      continue;
    }
    if (prev && prev.offsetMs === e.offsetMs) {
      if (!e.text.startsWith(prev.text)) s.srcRetract++;
      if (prev.tr && !e.tr.startsWith(prev.tr)) s.trRetract++;
    }
    prev = e;
  }
  s.minutes = run.audioSeconds / 60;
  s.errors = run.errors.length + (run.status === "done" ? 0 : 1);
  fs.writeFileSync(
    blocksOut,
    finals.map((f) => `[${(f.offsetMs / 1000).toFixed(1)}s +${(f.durationMs / 1000).toFixed(1)}s]\n  SRC ${f.text}\n  TR  ${f.tr}`).join("\n") + "\n",
  );
  return s;
}

const header = [
  "run", "clip", "lang", "status", "srcER", "refUnits", "termHit", "termRef", "finals", "lagMedMs", "lagP90Ms",
  "startToSealMedMs", "startToSealP90Ms",
  "firstDraftMedMs", "draftLagMedMs", "srcRetractPerMin", "trRetractPerMin", "blockSecMed", "blockSecP90",
  "blockUnitsMed",
];
console.log(header.join("\t"));
const row = (run: string, clip: string, lang: string, s: Stats) =>
  console.log([
    run, clip, lang, s.errors === 0 ? "ok" : `errors=${s.errors}`, (s.ed / s.refN).toFixed(3), s.refN,
    s.termRef === 0 ? "-" : (s.termHit / s.termRef).toFixed(2), s.termRef, s.finals,
    Math.round(pct(s.lags, 0.5)), Math.round(pct(s.lags, 0.9)),
    Math.round(pct(s.startToSeal, 0.5)), Math.round(pct(s.startToSeal, 0.9)), Math.round(pct(s.firstDraft, 0.5)),
    Math.round(pct(s.draftLag, 0.5)), (s.srcRetract / s.minutes).toFixed(1), (s.trRetract / s.minutes).toFixed(1),
    pct(s.blocks, 0.5).toFixed(1), pct(s.blocks, 0.9).toFixed(1), pct(s.blockUnits, 0.5),
  ].join("\t"));

for (const run of fs.readdirSync(runsDir).filter((d) => fs.statSync(path.join(runsDir, d)).isDirectory()).sort()) {
  const pooled: Record<Lang, Stats> = { en: empty(), th: empty() };
  for (const clip of clips) {
    const file = path.join(runsDir, run, `${clip.clip}.json`);
    if (!fs.existsSync(file)) continue;
    const data: RunFile = JSON.parse(fs.readFileSync(file, "utf8"));
    const ref = fs.readFileSync(path.join(refsDir, `${clip.clip}.txt`), "utf8");
    const s = score(data, ref, path.join(runsDir, run, `${clip.clip}.blocks.txt`));
    row(run, clip.clip, data.lang, s);
    pooled[data.lang] = merge(pooled[data.lang], s);
  }
  for (const lang of ["th", "en"] as const) if (pooled[lang].refN > 0) row(run, "ALL", lang, pooled[lang]);
}
