/**
 * Replays a 16 kHz mono s16le PCM file into one Gemini Live Translate session in
 * real time and prints one JSON line: transcripts, language codes, script checks,
 * first-draft latency, and whether interimInputTranscription ever arrived.
 *
 *   tsx scripts/bench-gemini.mts --lang en --pcm en.pcm --hint en
 *
 * --hint none omits inputAudioTranscription.languageCodes (auto-detect).
 * --echo true|false sets translationConfig.echoTargetLanguage (default false).
 * --vocab "Name One,Name Two" sets inputAudioTranscription.customVocabulary.
 * Needs GEMINI_API_KEY (reads .env via --env or cwd).
 */
import fs from "node:fs";
import { parseArgs } from "node:util";
import { GoogleGenAI, Modality } from "@google/genai";
import { loadEnvFile } from "../src/load-env.ts";

const { values: args } = parseArgs({
  options: {
    lang: { type: "string" },
    pcm: { type: "string" },
    hint: { type: "string", default: "none" },
    echo: { type: "string", default: "false" },
    vocab: { type: "string" },
    model: { type: "string", default: "gemini-3.5-live-translate-preview" },
    env: { type: "string" },
  },
});
loadEnvFile(args.env);
const source = args.lang === "th" ? "th" : "en";
const target = source === "en" ? "th" : "en";
const hint = args.hint === "none" ? undefined : args.hint!;
const echo = args.echo === "true";
const vocab = args.vocab?.split(",").map((v) => v.trim()).filter(Boolean) ?? [];

const pcm = fs.readFileSync(args.pcm!);
const CHUNK = 3200; // 100 ms
const TAIL_SILENCE_MS = 6000;

const inputs: string[] = [];
const inputPieceCodes: (string | null)[] = [];
const outputs: string[] = [];
const interims: string[] = [];
const inputCodes = new Set<string>();
const outputCodes = new Set<string>();
const errors: string[] = [];
let t0 = 0;
let firstInputMs = -1;
let firstOutputMs = -1;
let firstInterimMs = -1;

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const session = await ai.live.connect({
  model: args.model!,
  config: {
    responseModalities: [Modality.AUDIO],
    inputAudioTranscription: {
      ...(hint ? { languageCodes: [hint] } : {}),
      ...(vocab.length > 0 ? { customVocabulary: vocab } : {}),
    },
    outputAudioTranscription: {},
    translationConfig: { targetLanguageCode: target, echoTargetLanguage: echo },
  },
  callbacks: {
    onmessage: (message) => {
      const content = message.serverContent;
      if (!content) return;
      const at = t0 > 0 ? Date.now() - t0 : 0;
      if (content.inputTranscription?.text) {
        inputs.push(content.inputTranscription.text);
        inputPieceCodes.push(content.inputTranscription.languageCode ?? null);
        if (content.inputTranscription.languageCode) {
          inputCodes.add(content.inputTranscription.languageCode);
        }
        if (firstInputMs < 0) firstInputMs = at;
      }
      if (content.interimInputTranscription?.text) {
        interims.push(content.interimInputTranscription.text);
        if (firstInterimMs < 0) firstInterimMs = at;
      }
      if (content.outputTranscription?.text) {
        outputs.push(content.outputTranscription.text);
        if (content.outputTranscription.languageCode) {
          outputCodes.add(content.outputTranscription.languageCode);
        }
        if (firstOutputMs < 0) firstOutputMs = at;
      }
    },
    onerror: (e) => {
      errors.push(e.message);
    },
    onclose: (e) => {
      if (e.code !== 1000) errors.push(`close ${e.code}: ${e.reason}`);
    },
  },
});

const silence = Buffer.alloc(CHUNK);
const totalChunks = Math.ceil(pcm.length / CHUNK) + TAIL_SILENCE_MS / 100;
t0 = Date.now();
for (let i = 0; i < totalChunks; i++) {
  const start = i * CHUNK;
  const chunk = start < pcm.length ? pcm.subarray(start, start + CHUNK) : silence;
  session.sendRealtimeInput({
    audio: { data: chunk.toString("base64"), mimeType: "audio/pcm;rate=16000" },
  });
  const due = t0 + (i + 1) * 100;
  await new Promise((r) => setTimeout(r, Math.max(0, due - Date.now())));
}
session.close();

const THAI = /[฀-๿]/u;
const LATIN = /[A-Za-z]/u;
/** Letters that are neither plain ASCII Latin nor Thai (Vietnamese diacritics, CJK, Cyrillic…). */
const FOREIGN = /[^\P{L}A-Za-z฀-๿]/u;

const inputText = inputs.join("");
const outputText = outputs.join("");
const letters = (s: string, re: RegExp) => [...s].filter((c) => re.test(c)).length;
const scriptShare = (s: string, re: RegExp) => {
  const all = [...s].filter((c) => /\p{L}/u.test(c)).length;
  return all === 0 ? 0 : letters(s, re) / all;
};
const expectedScript = (lang: "en" | "th") => (lang === "en" ? LATIN : THAI);
const codeIsWrong = [...inputCodes].some(
  (code) => code.toLowerCase().split("-")[0] !== source,
);

console.log(
  JSON.stringify({
    lang: source,
    hint: hint ?? "none",
    echo,
    vocab: vocab.length,
    errors,
    // Wrong-language input: foreign letters, the other venue script, or a non-source code.
    inputWrongLang:
      FOREIGN.test(inputText) ||
      scriptShare(inputText, expectedScript(source)) < 0.9 ||
      codeIsWrong,
    outputRightScript:
      outputText.length > 0 && scriptShare(outputText, expectedScript(target)) >= 0.9,
    firstInputMs,
    firstOutputMs,
    firstDraftMs:
      firstInputMs < 0 || firstOutputMs < 0 ? -1 : Math.max(firstInputMs, firstOutputMs),
    interimCount: interims.length,
    firstInterimMs,
    inputCodes: [...inputCodes],
    outputCodes: [...outputCodes],
    input: inputText,
    output: outputText,
    inputPieces: inputs,
    inputPieceCodes,
  }),
);
process.exit(0);
