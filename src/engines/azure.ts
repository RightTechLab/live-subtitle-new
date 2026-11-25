import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { readPcm, type PcmStream } from "../audio.ts";
import {
  utterance,
  type EngineSink,
  type EngineStartOpts,
  type PauseLength,
  type TranslationEngine,
} from "../engine.ts";
import { otherLang, type Lang } from "../shared/board-event.ts";

const DEDUPE_MS = 2500;
const DRAFT_MIN_MS = 80;
const RECONNECT_BASE_MS = 1000;
/** 16 kHz s16le mono bytes per 100 ns result tick. */
const BYTES_PER_TICK = (16000 * 2) / 1e7;
/** Cap on audio held for replay after a reconnect (~20 s). */
const UNSEALED_MAX_BYTES = 16000 * 2 * 20;
const RECONNECT_MAX_MS = 15000;
/**
 * Force-seal run-on speech (Gemini's FORCE_MS idea): fast speakers rarely pause
 * long enough for Azure to seal, so blocks ran 25-30 s. From PAUSE_HUNT_MS of
 * speech, cut at the first pause; at FORCE_SEAL_MS, hold CUT_WINDOW_BYTES of
 * audio and cut at its quietest 60 ms. Blocks end up 8-13 s. The fallback cut
 * clips a word more often than a pause cut, so the hunt starts early.
 */
const PAUSE_HUNT_MS = 8000;
const FORCE_SEAL_MS = 12000;
const CUT_WINDOW_BYTES = 16000 * 2;
/** 10 ms of audio: the unit for measuring loudness. */
const FRAME_BYTES = 320;
/** A pause is this many frames 20 dB under the last 3 s (median); shorter dips are stop consonants. */
const PAUSE_FRAMES = 8;
const QUIET_RATIO = 0.01;
const LOUDNESS_FRAMES = 300;
/** How long the cut-off session gets to seal before its audio is replayed instead. */
const CUT_SEAL_TIMEOUT_MS = 5000;
/** Speech_SegmentationSilenceTimeoutMs per pause length; undefined keeps the SDK default. */
const SILENCE_TIMEOUT_MS: Record<PauseLength, string | undefined> = {
  normal: undefined,
  short: "300",
};
const PCM_FORMAT = sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
/** Retrying cannot fix these; surface them instead of looping. */
const FATAL_CANCEL = new Set([
  sdk.CancellationErrorCode.AuthenticationFailure,
  sdk.CancellationErrorCode.Forbidden,
  sdk.CancellationErrorCode.BadRequestParameters,
]);

/**
 * One continuous TranslationRecognizer (F0: 1 concurrent session).
 * Fixed source from FOH direction — Azure multilingual LID disables interim
 * translations (Learn: "Intermediate translation results aren't available
 * when you use multi-lingual speech translation").
 */
let activeStop: (() => Promise<void>) | undefined;

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required for ENGINE=azure`);
  }
  return value;
}

function pcmChunkToArrayBuffer(chunk: Uint8Array): ArrayBuffer {
  return chunk.buffer.slice(
    chunk.byteOffset,
    chunk.byteOffset + chunk.byteLength,
  ) as ArrayBuffer;
}

function localeOf(source: Lang): string {
  return source === "th" ? "th-TH" : "en-US";
}

/**
 * Azure th-TH writes สามารถ ("can") as 3ารถ, also inside ความสามารถ: it reads the
 * first syllable as the number three. No Thai word starts with า, so the swap
 * cannot hit real text.
 */
export function fixThai(text: string): string {
  return text.replaceAll("3ารถ", "สามารถ");
}

function translationOf(
  result: sdk.TranslationRecognitionResult,
  code: string,
): string {
  return (
    result.translations?.get(code)?.trim() ??
    result.translations?.get(code.split("-")[0]!)?.trim() ??
    ""
  );
}

function pairFrom(
  source: Lang,
  result: sdk.TranslationRecognitionResult,
  allowPlaceholder: boolean,
): { source: Lang; text: { en: string; th: string } } | null {
  const spoken = result.text?.trim() ?? "";
  if (spoken.length === 0) return null;

  const target = otherLang(source);
  const translated = translationOf(result, target);
  if (!translated && !allowPlaceholder) return null;

  const filler = translated.length > 0 ? translated : "…";
  if (source === "en") {
    return { source: "en", text: { en: spoken, th: fixThai(filler) } };
  }
  return { source: "th", text: { en: filler, th: fixThai(spoken) } };
}

function startRecognition(recognizer: sdk.TranslationRecognizer): Promise<void> {
  return new Promise((resolve, reject) => {
    recognizer.startContinuousRecognitionAsync(
      () => resolve(),
      (err) => reject(new Error(err)),
    );
  });
}

function stopRecognition(recognizer: sdk.TranslationRecognizer): Promise<void> {
  return new Promise((resolve) => {
    recognizer.stopContinuousRecognitionAsync(
      () => resolve(),
      () => resolve(),
    );
  });
}

/** Energy of each 10 ms frame of s16le audio. */
function frameEnergies(audio: Uint8Array): number[] {
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  const energies: number[] = [];
  for (let start = 0; start + FRAME_BYTES <= audio.byteLength; start += FRAME_BYTES) {
    let energy = 0;
    for (let i = start; i < start + FRAME_BYTES; i += 2) {
      const sample = view.getInt16(i, true);
      energy += sample * sample;
    }
    energies.push(energy);
  }
  return energies;
}

/** Byte offset of the middle of the quietest 60 ms: the likeliest gap between words. */
function quietestCut(audio: Uint8Array): number {
  const energies = frameEnergies(audio);
  const span = 6;
  let best = 0;
  let quietest = Infinity;
  for (let start = 0; start + span <= energies.length; start++) {
    let energy = 0;
    for (let i = start; i < start + span; i++) energy += energies[i]!;
    if (energy < quietest) {
      quietest = energy;
      best = start;
    }
  }
  return (best + span / 2) * FRAME_BYTES;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** One websocket session: the recognizer plus the push stream it reads. */
type Connection = {
  recognizer: sdk.TranslationRecognizer;
  push: sdk.PushAudioInputStream;
  /** Settles when the session is canceled: true at end of stream, once Azure sealed everything it was sent. */
  ended: Promise<boolean>;
};

async function closeConnection({ recognizer, push }: Connection): Promise<void> {
  await stopRecognition(recognizer);
  try {
    push.close();
  } catch {
    /* ignore */
  }
  try {
    recognizer.close();
  } catch {
    /* ignore */
  }
}

export const azureEngine: TranslationEngine = {
  async start(sink: EngineSink, opts?: EngineStartOpts) {
    const key = requireEnv("AZURE_SPEECH_KEY");
    const region = requireEnv("AZURE_SPEECH_REGION");
    const source: Lang = opts?.source === "th" ? "th" : "en";
    const target = otherLang(source);
    const pauseLength: PauseLength = opts?.pauseLength ?? "normal";
    /** Off: never cut long speech; Azure seals only at its own silence timeout. */
    const cutLongSpeech = opts?.forceSeal ?? true;

    let pcm: PcmStream | undefined;
    let live: Connection | undefined;
    /** A session cut off by a force-seal: it may still publish its last block. */
    let closing: Connection | undefined;
    let reconnecting = false;
    let stopped = false;
    /**
     * Audio not yet sealed into a block. A reconnect replays it into the new
     * session, so the sentence in flight and the gap are captioned late, not lost.
     */
    const unsealed: ArrayBuffer[] = [];
    let unsealedBytes = 0;
    /** Stream byte offset of unsealed[0] in the live session. */
    let unsealedStart = 0;
    const dropOldest = () => {
      const chunk = unsealed.shift()!;
      unsealedBytes -= chunk.byteLength;
      unsealedStart += chunk.byteLength;
    };
    const sealThrough = (result: sdk.RecognitionResult) => {
      const end = (result.offset + result.duration) * BYTES_PER_TICK;
      while (unsealed.length > 0 && unsealedStart + unsealed[0]!.byteLength <= end) {
        dropOldest();
      }
    };
    const feed = (buf: ArrayBuffer) => {
      live?.push.write(buf);
      unsealed.push(buf);
      unsealedBytes += buf.byteLength;
      while (unsealedBytes > UNSEALED_MAX_BYTES) dropOldest();
    };
    /** Audio held back from Azure while a force-seal picks its cut point. */
    let held: ArrayBuffer[] | undefined;
    let heldBytes = 0;
    const releaseHeld = () => {
      const chunks = held ?? [];
      held = undefined;
      heldBytes = 0;
      for (const chunk of chunks) feed(chunk);
    };
    /** Stream offset (ticks) where the open utterance began; undefined between utterances. */
    let openTicks: number | undefined;
    /** Consecutive quiet frames while hunting for a pause to cut at. */
    let quietFrames = 0;
    /** Frame energies of the last 3 s: the loudness a pause is measured against. */
    const loudness: number[] = [];
    const endUtterance = () => {
      openTicks = undefined;
      quietFrames = 0;
    };
    /** Byte offset just past the first pause of PAUSE_FRAMES, if it has one. */
    const pauseEnd = (energies: readonly number[]): number | undefined => {
      const quiet = median(loudness) * QUIET_RATIO;
      for (let i = 0; i < energies.length; i++) {
        quietFrames = energies[i]! <= quiet ? quietFrames + 1 : 0;
        if (quietFrames >= PAUSE_FRAMES) return (i + 1) * FRAME_BYTES;
      }
      return undefined;
    };
    const openMs = () =>
      openTicks === undefined
        ? 0
        : ((unsealedStart + unsealedBytes) / BYTES_PER_TICK - openTicks) / 1e4;
    let lastEmit = { en: "", th: "", at: 0 };
    let lastDraft = { en: "", th: "", at: 0 };

    const config = sdk.SpeechTranslationConfig.fromSubscription(key, region);
    // Fixed source → interim recognizing + translating events (not multilingual).
    config.speechRecognitionLanguage = localeOf(source);
    config.addTargetLanguage(target);
    const silenceTimeout = SILENCE_TIMEOUT_MS[pauseLength];
    if (silenceTimeout !== undefined) {
      config.setProperty(sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, silenceTimeout);
    }
    // Event names, sponsors, jargon. Measured on names: 15% → 0% word errors.
    const phrases = opts?.phrases ?? [];

    const publishFinal = (result: sdk.TranslationRecognitionResult) => {
      const pair = pairFrom(source, result, false);
      if (!pair) return;
      const now = Date.now();
      if (
        pair.text.en === lastEmit.en &&
        pair.text.th === lastEmit.th &&
        now - lastEmit.at < DEDUPE_MS
      ) {
        return;
      }
      try {
        sink.final(utterance(pair.source, pair.text));
        lastEmit = { en: pair.text.en, th: pair.text.th, at: now };
        lastDraft = { en: "", th: "", at: 0 };
        console.log(
          `azure block ${pair.source}: en=${JSON.stringify(pair.text.en)} th=${JSON.stringify(pair.text.th)}`,
        );
      } catch (err) {
        console.error(
          "azure skipped utterance:",
          err instanceof Error ? err.message : err,
        );
      }
    };

    const publishDraft = (result: sdk.TranslationRecognitionResult) => {
      if (!sink.draft) return;
      const pair = pairFrom(source, result, true);
      if (!pair) return;
      const now = Date.now();
      if (pair.text.en === lastDraft.en && pair.text.th === lastDraft.th) {
        return;
      }
      if (now - lastDraft.at < DRAFT_MIN_MS) return;
      lastDraft = { en: pair.text.en, th: pair.text.th, at: now };
      try {
        sink.draft(pair.text);
        console.log(
          `azure draft ${pair.source}: en=${JSON.stringify(pair.text.en)} th=${JSON.stringify(pair.text.th)}`,
        );
      } catch (err) {
        console.error(
          "azure skipped draft:",
          err instanceof Error ? err.message : err,
        );
      }
    };

    /**
     * Only the live recognizer may publish. `onOpenFailed` catches a cancel
     * during open: the SDK reports a failed connect as canceled, then still
     * resolves startContinuousRecognitionAsync.
     */
    const wire = (
      recognizer: sdk.TranslationRecognizer,
      onOpenFailed: (details: string) => void,
      onEnded: (sealed: boolean) => void,
    ) => {
      const isLive = () => !stopped && live?.recognizer === recognizer;
      const mayPublish = () => isLive() || (!stopped && closing?.recognizer === recognizer);
      recognizer.recognizing = (_s, e) => {
        if (!mayPublish()) return;
        if (isLive() && openTicks === undefined) openTicks = e.result.offset;
        if (
          e.result.reason === sdk.ResultReason.TranslatingSpeech ||
          (e.result.text?.trim()?.length ?? 0) > 0
        ) {
          publishDraft(e.result);
        }
      };
      recognizer.recognized = (_s, e) => {
        if (!mayPublish()) return;
        sealThrough(e.result);
        if (isLive()) {
          // Azure sealed on its own: no force-seal needed.
          endUtterance();
          if (held) releaseHeld();
        }
        if (e.result.reason === sdk.ResultReason.TranslatedSpeech) {
          publishFinal(e.result);
          return;
        }
        if (e.result.reason === sdk.ResultReason.RecognizedSpeech) {
          console.warn(
            "azure recognized speech but not translated:",
            JSON.stringify(e.result.text ?? ""),
          );
          return;
        }
        if (e.result.reason === sdk.ResultReason.NoMatch) {
          console.warn("azure NoMatch (silence / unclear audio)");
        }
      };
      recognizer.canceled = (_s, e) => {
        onEnded(e.reason === sdk.CancellationReason.EndOfStream);
        if (stopped || e.reason !== sdk.CancellationReason.Error) return;
        console.error(
          `azure recognizer canceled (${sdk.CancellationErrorCode[e.errorCode]}):`,
          e.errorDetails,
        );
        if (!live) {
          onOpenFailed(e.errorDetails);
          return;
        }
        if (FATAL_CANCEL.has(e.errorCode) || !isLive()) return;
        void reconnect("dropped");
      };
      recognizer.sessionStarted = () => {
        console.log("azure session started");
      };
      recognizer.sessionStopped = () => {
        console.log("azure session stopped");
      };
    };

    const open = async (): Promise<Connection> => {
      const push = sdk.AudioInputStream.createPushStream(PCM_FORMAT);
      const recognizer = new sdk.TranslationRecognizer(
        config,
        sdk.AudioConfig.fromStreamInput(push),
      );
      let openFailure: string | undefined;
      let settle: (sealed: boolean) => void = () => {};
      const ended = new Promise<boolean>((resolve) => {
        settle = resolve;
      });
      wire(
        recognizer,
        (details) => {
          openFailure = details;
        },
        (sealed) => settle(sealed),
      );
      if (phrases.length > 0) {
        const list = sdk.PhraseListGrammar.fromRecognizer(recognizer);
        for (const phrase of phrases) list.addPhrase(phrase);
      }
      const conn = { recognizer, push, ended };
      try {
        await startRecognition(recognizer);
        if (openFailure !== undefined) throw new Error(openFailure);
      } catch (err) {
        await closeConnection(conn);
        throw err;
      }
      return conn;
    };

    /**
     * The SDK retries a dropped websocket a few times, then cancels for good.
     * Over an 8 h session that would silently end captions, so reopen with
     * backoff, replaying unsealed audio into the new session.
     */
    const reconnect = async (reason: "dropped" | "force-seal") => {
      if (stopped || reconnecting) return;
      reconnecting = true;
      const dead = live;
      live = undefined;
      endUtterance();
      releaseHeld();
      if (dead) await closeConnection(dead);
      for (let attempt = 0; !stopped; attempt++) {
        if (attempt > 0) {
          await new Promise((r) =>
            setTimeout(r, Math.min(RECONNECT_BASE_MS * 2 ** (attempt - 1), RECONNECT_MAX_MS)),
          );
        }
        if (stopped) break;
        try {
          const conn = await open();
          if (stopped) {
            await closeConnection(conn);
            break;
          }
          for (const chunk of unsealed) conn.push.write(chunk);
          unsealedStart = 0;
          live = conn;
          console.log(`azure reopened (${reason}) after ${attempt + 1} attempt(s)`);
          break;
        } catch (err) {
          console.error(
            "azure reconnect failed:",
            err instanceof Error ? err.message : err,
          );
        }
      }
      reconnecting = false;
    };

    /**
     * Seal a run-on utterance by ending its audio stream at a quiet point:
     * Azure then seals it with its own translation. (A text-level seal cannot
     * work: Azure re-translates the whole utterance on every event, so the
     * published translation is not a prefix of the later ones.) A new session
     * takes the audio after the cut, as on reconnect.
     */
    const forceSeal = async (
      head: Uint8Array,
      tail: Uint8Array,
      at: "pause" | "quietest",
    ) => {
      const old = live;
      if (head.byteLength > 0) feed(pcmChunkToArrayBuffer(head));
      if (!old) {
        if (tail.byteLength > 0) feed(pcmChunkToArrayBuffer(tail));
        return;
      }
      const cutAt = unsealedStart + unsealedBytes;
      const spokenMs = openMs();
      live = undefined;
      endUtterance();
      closing = old;
      if (tail.byteLength > 0) feed(pcmChunkToArrayBuffer(tail));
      old.push.close();
      console.log(`azure force-seal at ${at} after ${(spokenMs / 1000).toFixed(1)} s of speech`);
      const sealed = await Promise.race([
        old.ended,
        new Promise<boolean>((r) => setTimeout(() => r(false), CUT_SEAL_TIMEOUT_MS)),
      ]);
      closing = undefined;
      await closeConnection(old);
      if (sealed) {
        // The old session sealed everything before the cut; replay only what follows.
        while (unsealed.length > 0 && unsealedStart + unsealed[0]!.byteLength <= cutAt) {
          dropOldest();
        }
      } else {
        console.warn("azure force-seal: old session did not seal; replaying its audio");
      }
      await reconnect("force-seal");
    };

    live = await open();
    console.log(
      `azure recognizer open (fixed ${localeOf(source)} → ${target}, ${phrases.length} phrases, pause ${pauseLength}, force-seal ${cutLongSpeech ? "on" : "off"})`,
    );

    try {
      pcm = readPcm();
    } catch (err) {
      await closeConnection(live);
      throw err;
    }
    console.log(
      `azure capture started device=${process.env.AUDIO_DEVICE?.trim() || "0"} region=${region}`,
    );

    activeStop = async () => {
      stopped = true;
      await pcm?.stop();
      if (live) await closeConnection(live);
      if (closing) await closeConnection(closing);
      live = undefined;
      closing = undefined;
      activeStop = undefined;
    };

    void (async () => {
      try {
        for await (const chunk of pcm!) {
          if (stopped) break;
          const buf = pcmChunkToArrayBuffer(chunk);
          if (held) {
            held.push(buf);
            heldBytes += buf.byteLength;
            if (heldBytes >= CUT_WINDOW_BYTES) {
              const audio = Buffer.concat(held.map((piece) => Buffer.from(piece)));
              held = undefined;
              heldBytes = 0;
              const at = quietestCut(audio);
              void forceSeal(audio.subarray(0, at), audio.subarray(at), "quietest");
            }
            continue;
          }
          const energies = frameEnergies(chunk);
          const pause =
            cutLongSpeech && live && openMs() >= PAUSE_HUNT_MS ? pauseEnd(energies) : undefined;
          loudness.push(...energies);
          loudness.splice(0, Math.max(0, loudness.length - LOUDNESS_FRAMES));
          if (pause !== undefined) {
            void forceSeal(chunk.subarray(0, pause), chunk.subarray(pause), "pause");
            continue;
          }
          feed(buf);
          if (cutLongSpeech && live && openMs() >= FORCE_SEAL_MS) held = [];
        }
      } catch (err) {
        if (!stopped) {
          console.error(
            "azure audio pump failed:",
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
