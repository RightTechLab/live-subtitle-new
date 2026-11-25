/**
 * Replays a 16 kHz mono s16le PCM file into one Azure TranslationRecognizer in
 * real time and writes every draft / final event to --out as JSON, for
 * scripts/score-azure.mts to score offline.
 *
 *   tsx scripts/bench-azure.mts --lang th --pcm clip.pcm --config base \
 *     --ledger runs/ledger.tsv --out runs/base/clip.json [--phrases-file phrases.json]
 *
 * F0 guards, all enforced here so a driver loop cannot skip them:
 * - Ledger: the clip's full audio length is reserved before the session opens
 *   and counted whether the run finishes or not. Refuses (exit 2) when
 *   reserved + this clip would pass --budget-s.
 * - One session: refuses while the hub at --hub reports "running":true
 *   (waits up to --hub-wait-s, then exit 3), holds a lock file next to the
 *   ledger, and aborts its own run if the hub starts mid-run.
 * - Any Azure cancellation writes ABORT next to the ledger (exit 4); every
 *   later run refuses until a person reads the error and deletes ABORT.
 *
 * The stream ends with push.close() (no tail silence), so billed audio is
 * exactly the PCM length. Needs AZURE_SPEECH_KEY / AZURE_SPEECH_REGION.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { loadEnvFile } from "../src/load-env.ts";
import { parsePhraseLists } from "../src/phrases.ts";

const CONFIGS: Record<string, [sdk.PropertyId, string][]> = {
  base: [],
  stable: [[sdk.PropertyId.SpeechServiceResponse_TranslationRequestStablePartialResult, "true"]],
  thresh3: [[sdk.PropertyId.SpeechServiceResponse_StablePartialResultThreshold, "3"]],
  seg200: [[sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, "200"]],
  seg300: [[sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, "300"]],
  seg400: [[sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, "400"]],
  seg500: [[sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, "500"]],
  seg1000: [[sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, "1000"]],
  seg1500: [[sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, "1500"]],
  semantic: [[sdk.PropertyId.Speech_SegmentationStrategy, "Semantic"]],
  postref: [[sdk.PropertyId.SpeechServiceResponse_PostProcessingOption, "PostRefinement"]],
};

const { values: args } = parseArgs({
  options: {
    lang: { type: "string" },
    pcm: { type: "string" },
    config: { type: "string", default: "base" },
    env: { type: "string" },
    phrases: { type: "string" },
    "phrases-file": { type: "string" },
    ledger: { type: "string" },
    "budget-s": { type: "string", default: "3600" },
    hub: { type: "string", default: "http://127.0.0.1:8787/api/control" },
    "hub-wait-s": { type: "string", default: "900" },
    label: { type: "string" },
    out: { type: "string" },
  },
});

function fail(code: number, message: string): never {
  console.error(`bench-azure: ${message}`);
  process.exit(code);
}

if (!args.pcm || !args.ledger || !args.out) fail(1, "--pcm, --ledger and --out are required");
const pcmPath = args.pcm;
const ledgerPath = args.ledger;
const outPath = args.out;
loadEnvFile(args.env);
const source = args.lang === "th" ? "th" : "en";
const target = source === "en" ? "th" : "en";
const props = CONFIGS[args.config!] ?? fail(1, `unknown --config ${args.config}`);
const phrases = args["phrases-file"]
  ? parsePhraseLists(JSON.parse(fs.readFileSync(args["phrases-file"], "utf8")))[source]
  : (args.phrases?.split(",").map((p) => p.trim()).filter(Boolean) ?? []);
const configName = phrases.length > 0 ? `${args.config}+phrases` : args.config!;
const label = args.label ?? `${configName}:${path.basename(pcmPath)}`;

const pcm = fs.readFileSync(pcmPath);
const CHUNK = 3200; // 100 ms
const audioSeconds = pcm.length / 32000;

// --- F0 guards -------------------------------------------------------------
const ledgerDir = path.dirname(ledgerPath);
const abortFile = path.join(ledgerDir, "ABORT");
const lockFile = path.join(ledgerDir, "azure.lock");
if (fs.existsSync(abortFile)) {
  fail(4, `${abortFile} exists (an earlier run hit an Azure error); read it, then delete it to continue`);
}

async function hubRunning(): Promise<boolean | "unreachable"> {
  try {
    const res = await fetch(args.hub!, { signal: AbortSignal.timeout(3000) });
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null && "running" in body && body.running === true;
  } catch {
    return "unreachable";
  }
}

const hubWaitUntil = Date.now() + Number(args["hub-wait-s"]) * 1000;
for (;;) {
  const state = await hubRunning();
  if (state !== true) {
    if (state === "unreachable") console.error("bench-azure: hub unreachable, treating it as stopped");
    break;
  }
  if (Date.now() > hubWaitUntil) fail(3, "hub is running (it holds the one F0 session); gave up waiting");
  console.error("bench-azure: hub is running; rechecking in 20 s");
  await new Promise((r) => setTimeout(r, 20_000));
}

let lockFd: number;
try {
  lockFd = fs.openSync(lockFile, "wx");
} catch {
  fail(3, `${lockFile} exists: another bench run holds the F0 session (delete it only if no run is alive)`);
}
fs.writeSync(lockFd, `${process.pid}\n`);
process.on("exit", () => {
  try {
    fs.closeSync(lockFd);
    fs.unlinkSync(lockFile);
  } catch {
    /* already gone */
  }
});

if (!fs.existsSync(ledgerPath)) fs.writeFileSync(ledgerPath, "ts\tlabel\tkind\tseconds\tnote\n");
const spent = fs
  .readFileSync(ledgerPath, "utf8")
  .split("\n")
  .slice(1)
  .map((line) => line.split("\t"))
  .filter((cells) => cells[2] === "reserve")
  .reduce((sum, cells) => sum + Number(cells[3]), 0);
const budget = Number(args["budget-s"]);
if (spent + audioSeconds > budget) {
  fail(2, `budget: ${spent.toFixed(1)} s spent + ${audioSeconds.toFixed(1)} s > ${budget} s; refusing`);
}
const ledgerRow = (kind: string, seconds: number, note: string) =>
  fs.appendFileSync(
    ledgerPath,
    `${new Date().toISOString()}\t${label}\t${kind}\t${seconds.toFixed(2)}\t${note.replace(/[\t\n]/g, " ")}\n`,
  );
ledgerRow("reserve", audioSeconds, `spent before ${spent.toFixed(1)} s`);

// --- Session ---------------------------------------------------------------
const config = sdk.SpeechTranslationConfig.fromSubscription(
  process.env.AZURE_SPEECH_KEY!,
  process.env.AZURE_SPEECH_REGION!,
);
config.speechRecognitionLanguage = source === "th" ? "th-TH" : "en-US";
config.addTargetLanguage(target);
for (const [id, value] of props) config.setProperty(id, value);

const push = sdk.AudioInputStream.createPushStream(
  sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1),
);
const recognizer = new sdk.TranslationRecognizer(
  config,
  sdk.AudioConfig.fromStreamInput(push),
);
if (phrases.length > 0) {
  const list = sdk.PhraseListGrammar.fromRecognizer(recognizer);
  for (const phrase of phrases) list.addPhrase(phrase);
}

type Event = {
  kind: "draft" | "final";
  wallMs: number;
  offsetMs: number;
  durationMs: number;
  text: string;
  tr: string;
};
const events: Event[] = [];
const errors: string[] = [];
let t0 = 0;
const record = (kind: Event["kind"], r: sdk.TranslationRecognitionResult) => {
  if (!r.text) return;
  events.push({
    kind,
    wallMs: Date.now() - t0,
    offsetMs: r.offset / 1e4,
    durationMs: r.duration / 1e4,
    text: r.text,
    tr: r.translations?.get(target) ?? "",
  });
};

let sessionStopped: () => void = () => {};
const stoppedPromise = new Promise<void>((ok) => {
  sessionStopped = ok;
});
recognizer.recognizing = (_s, e) => record("draft", e.result);
recognizer.recognized = (_s, e) => {
  if (e.result.reason === sdk.ResultReason.TranslatedSpeech) record("final", e.result);
};
recognizer.canceled = (_s, e) => {
  if (e.reason === sdk.CancellationReason.Error) {
    errors.push(`${sdk.CancellationErrorCode[e.errorCode]}: ${e.errorDetails}`);
  }
  sessionStopped();
};
recognizer.sessionStopped = () => sessionStopped();

let hubTookOver = false;
const hubPoll = setInterval(() => {
  void hubRunning().then((state) => {
    if (state === true) hubTookOver = true;
  });
}, 5000);

await new Promise<void>((ok, reject) =>
  recognizer.startContinuousRecognitionAsync(ok, (err) => reject(new Error(err))),
);

t0 = Date.now();
const totalChunks = Math.ceil(pcm.length / CHUNK);
for (let i = 0; i < totalChunks && errors.length === 0 && !hubTookOver; i++) {
  const chunk = pcm.subarray(i * CHUNK, (i + 1) * CHUNK);
  push.write(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer);
  const due = t0 + (i + 1) * 100;
  await new Promise((r) => setTimeout(r, Math.max(0, due - Date.now())));
}
push.close();
// End of stream makes the service seal the last phrase and stop the session.
await Promise.race([stoppedPromise, new Promise((r) => setTimeout(r, 15_000))]);
clearInterval(hubPoll);
await new Promise<void>((ok) => recognizer.stopContinuousRecognitionAsync(ok, () => ok()));
recognizer.close();

const status = errors.length > 0 ? "azure-error" : hubTookOver ? "hub-started" : "done";
ledgerRow(status, 0, errors.join(" | "));
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(
  outPath,
  JSON.stringify({
    label,
    config: configName,
    lang: source,
    pcm: path.resolve(pcmPath),
    audioSeconds,
    phrases: phrases.length,
    status,
    errors,
    events,
  }),
);
const finals = events.filter((e) => e.kind === "final").length;
console.log(`${label}: ${status}, ${finals} finals, ${events.length - finals} drafts -> ${outPath}`);
if (errors.length > 0) {
  fs.writeFileSync(abortFile, `${new Date().toISOString()} ${label}\n${errors.join("\n")}\n`);
  process.exit(4);
}
process.exit(hubTookOver ? 3 : 0);
