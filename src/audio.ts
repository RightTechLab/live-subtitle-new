import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process";
import fs from "node:fs";
import type { Readable } from "node:stream";

export type PcmStream = AsyncIterable<Uint8Array> & {
  readonly sampleRateHz: 16000;
  readonly channels: 1;
  readonly encoding: "pcm_s16le";
  stop(): Promise<void>;
};

export type AudioDevice = {
  readonly id: string;
  readonly name: string;
};

const SAMPLE_RATE = 16000;
const WINDOWS = process.platform === "win32";
/** 100 ms of mono s16le at 16 kHz. */
const CHUNK_BYTES = SAMPLE_RATE * 2 * 0.1;

type LevelListener = (level: number) => void;

let levelListener: LevelListener | undefined;

/** One listener receives the RMS (0..1) of every 100 ms chunk any capture reads. */
export function setLevelListener(fn: LevelListener | undefined): void {
  levelListener = fn;
}

/** RMS of s16le samples, normalized so full scale is 1. */
function rms(chunk: Buffer): number {
  let sum = 0;
  const samples = chunk.length / 2;
  for (let i = 0; i < chunk.length; i += 2) {
    const sample = chunk.readInt16LE(i) / 32768;
    sum += sample * sample;
  }
  return Math.min(1, Math.sqrt(sum / samples));
}

async function* readChunks(
  stream: Readable,
  onClose: () => void,
): AsyncGenerator<Uint8Array> {
  let pending = Buffer.alloc(0);
  try {
    for await (const piece of stream) {
      pending = Buffer.concat([pending, Buffer.from(piece)]);
      while (pending.length >= CHUNK_BYTES) {
        const chunk = pending.subarray(0, CHUNK_BYTES);
        pending = pending.subarray(CHUNK_BYTES);
        levelListener?.(rms(chunk));
        yield new Uint8Array(chunk);
      }
    }
  } finally {
    onClose();
  }
}

function wrap(
  iterator: AsyncGenerator<Uint8Array>,
  stop: () => Promise<void>,
): PcmStream {
  return {
    sampleRateHz: SAMPLE_RATE,
    channels: 1,
    encoding: "pcm_s16le",
    stop,
    [Symbol.asyncIterator]() {
      return iterator;
    },
  };
}

function ffmpegMic(device: string): PcmStream {
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    ...micInputArgs(device),
    "-ac",
    "1",
    "-ar",
    String(SAMPLE_RATE),
    "-f",
    "s16le",
    "-acodec",
    "pcm_s16le",
    "pipe:1",
  ];

  let child: ChildProcessByStdio<null, Readable, Readable>;
  try {
    child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    throw new Error(
      `ffmpeg failed to start for mic capture: ${err instanceof Error ? err.message : err}`,
    );
  }

  let intentionalStop = false;
  let stderr = "";
  child.stderr.on("data", (buf: Buffer) => {
    stderr += buf.toString("utf8");
    if (stderr.length > 2000) stderr = stderr.slice(-2000);
  });

  child.on("exit", (code) => {
    if (intentionalStop) return;
    if (code && code !== 0) {
      console.error(
        `ffmpeg mic exited ${code}${stderr.trim() ? `: ${stderr.trim()}` : ""}`,
      );
    }
  });

  const killChild = (): Promise<void> =>
    new Promise((resolve) => {
      intentionalStop = true;
      if (child.exitCode !== null || child.killed) {
        child.stdout.destroy();
        resolve();
        return;
      }
      child.stdout.destroy();
      child.kill("SIGTERM");
      const force = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, 500);
      child.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
    });

  const iterator = readChunks(child.stdout, () => {
    void killChild();
  });

  return wrap(iterator, killChild);
}

function fifoPcm(filePath: string): PcmStream {
  const stream = fs.createReadStream(filePath);
  const iterator = readChunks(stream, () => {
    stream.destroy();
  });
  return wrap(iterator, async () => {
    stream.destroy();
  });
}

export function currentAudioDeviceId(): string {
  return process.env.AUDIO_DEVICE?.trim() || "0";
}

/** Parse macOS avfoundation audio device lines from ffmpeg stderr. */
export function parseAvfoundationAudioDevices(raw: string): AudioDevice[] {
  const devices: AudioDevice[] = [];
  let inAudio = false;
  for (const line of raw.split(/\r?\n/)) {
    if (/AVFoundation audio devices:/i.test(line)) {
      inAudio = true;
      continue;
    }
    if (inAudio && /AVFoundation video devices:/i.test(line)) {
      break;
    }
    if (!inAudio) continue;
    const match = line.match(/\[(\d+)\]\s+(.+?)\s*$/);
    if (match) {
      devices.push({ id: match[1]!, name: match[2]!.trim() });
    }
  }
  return devices;
}

/** Newer ffmpeg tags each device line `"Name" (audio)`; ffmpeg 4.4 and earlier lists them under "DirectShow audio/video devices" headers instead. */
export function parseDshowAudioDevices(raw: string): AudioDevice[] {
  const names: string[] = [];
  let inAudioSection = false;
  for (const line of raw.split(/\r?\n/)) {
    if (/DirectShow audio devices/i.test(line)) {
      inAudioSection = true;
      continue;
    }
    if (/DirectShow video devices/i.test(line)) {
      inAudioSection = false;
      continue;
    }
    if (/Alternative name/i.test(line)) continue;
    const match = line.match(/"([^"]+)"(?:\s+\(([^)]*)\))?\s*$/);
    if (!match) continue;
    const kind = match[2];
    if (kind === undefined ? inAudioSection : kind.includes("audio")) {
      names.push(match[1]!);
    }
  }
  return names.map((name, i) => ({ id: String(i), name }));
}

const LIST_DEVICES_ARGS = WINDOWS
  ? ["-hide_banner", "-f", "dshow", "-list_devices", "true", "-i", "dummy"]
  : ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""];

const parseAudioDevices = WINDOWS
  ? parseDshowAudioDevices
  : parseAvfoundationAudioDevices;

function micInputArgs(device: string): string[] {
  if (!WINDOWS) return ["-f", "avfoundation", "-i", `:${device}`];
  const listed = spawnSync("ffmpeg", LIST_DEVICES_ARGS, {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (listed.error) {
    throw new Error(`ffmpeg failed to list devices: ${listed.error.message}`);
  }
  const devices = parseDshowAudioDevices(listed.stderr);
  const match = devices.find((d) => d.id === device);
  if (!match) {
    const known =
      devices.map((d) => `${d.id}=${d.name}`).join(", ") ||
      `none; ffmpeg said: ${listed.stderr.trim().slice(-300)}`;
    throw new Error(`no dshow audio device ${device} (found: ${known})`);
  }
  // dshow defaults to the device's own buffer, typically a multiple of 500 ms; 50 ms keeps captions close to the speaker.
  return ["-f", "dshow", "-audio_buffer_size", "50", "-i", `audio=${match.name}`];
}

export function listAudioDevices(): Promise<AudioDevice[]> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn("ffmpeg", LIST_DEVICES_ARGS, {
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      reject(
        new Error(
          `ffmpeg failed to list devices: ${err instanceof Error ? err.message : err}`,
        ),
      );
      return;
    }

    child.stderr.on("data", (buf: Buffer) => {
      stderr += buf.toString("utf8");
    });
    child.on("error", (err) => {
      reject(err);
    });
    child.on("close", () => {
      resolve(parseAudioDevices(stderr));
    });
  });
}

/**
 * FOH / local capture door.
 * AUDIO_SOURCE=mic (default) uses ffmpeg avfoundation (macOS) or dshow (Windows).
 * Set AUDIO_DEVICE (default 0) to a position in the device list.
 * AUDIO_SOURCE=fifo:/path/to.pcm reads raw s16le mono 16 kHz.
 */
export function readPcm(): PcmStream {
  const source = process.env.AUDIO_SOURCE?.trim() || "mic";
  if (source === "mic") {
    return ffmpegMic(currentAudioDeviceId());
  }
  if (source.startsWith("fifo:")) {
    const filePath = source.slice("fifo:".length);
    if (filePath.length === 0) {
      throw new Error("AUDIO_SOURCE=fifo: requires a path");
    }
    return fifoPcm(filePath);
  }
  throw new Error(
    `AUDIO_SOURCE must be mic or fifo:/path (got ${JSON.stringify(source)})`,
  );
}
