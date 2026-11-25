import type { IncomingMessage, ServerResponse } from "node:http";
import {
  currentAudioDeviceId,
  listAudioDevices,
  setLevelListener,
} from "./audio.ts";
import { isPauseLength, type PauseLength, type TranslationEngine } from "./engine.ts";
import type { Mode } from "./engines/index.ts";
import { selectEngine } from "./engines/index.ts";
import { runFixture } from "./fixture.ts";
import type { Hub } from "./hub.ts";
import {
  AZURE_MODEL,
  currentChoiceForMode,
  listEngineChoices,
  modeFromChoice,
} from "./models.ts";
import {
  loadPhraseLists,
  parsePhraseLists,
  PHRASES_FILE,
  savePhraseLists,
  type PhraseLists,
} from "./phrases.ts";
import { isLang, type Lang } from "./shared/board-event.ts";

export type ControlState = {
  running: boolean;
  phase: "fixture" | "live" | "down";
  engine: "fixture" | "gemini" | "azure";
  audioDevice: string;
  model: string;
  source: Lang;
  pauseLength: PauseLength;
  forceSeal: boolean;
};

export type Control = {
  state(): ControlState;
  start(): Promise<void>;
  stop(): Promise<void>;
  setAudioDevice(id: string): Promise<void>;
  setModel(id: string): Promise<void>;
  setSource(source: Lang): Promise<void>;
  setPauseLength(pauseLength: PauseLength): Promise<void>;
  setForceSeal(forceSeal: boolean): Promise<void>;
  setPhrases(raw: unknown): Promise<void>;
  handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean>;
};

function readJsonBody(
  req: IncomingMessage,
  maxBytes = 64_000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      if (chunks.reduce((n, c) => n + c.length, 0) > maxBytes) {
        reject(new Error("body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (raw.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const raw = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(raw);
}

function engineLabel(mode: Mode): ControlState["engine"] {
  return mode.kind === "fixture" ? "fixture" : mode.id;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((phrase, i) => phrase === b[i]);
}

export function createControl(opts: {
  getHub: () => Hub;
  mode: Mode;
}): Control {
  const { getHub } = opts;
  let mode: Mode = opts.mode;
  let sourceLang: Lang = "en";
  let pauseLength: PauseLength = "normal";
  let forceSeal = true;
  let running = false;
  let starting = false;
  let stopFixture: (() => void) | undefined;
  let liveEngine: TranslationEngine | undefined;
  let phrases: PhraseLists = loadPhraseLists(PHRASES_FILE);
  /** Both live engines bias recognition to the source list; rehearsal has no ASR. */
  const phrasesApply = () => mode.kind === "engine";
  setLevelListener((level) => getHub().level(level));

  const control: Control = {
    state() {
      const engine = engineLabel(mode);
      return {
        running,
        phase: getHub().getPhase(),
        engine,
        audioDevice: currentAudioDeviceId(),
        model: currentChoiceForMode(mode),
        source: sourceLang,
        pauseLength,
        forceSeal,
      };
    },

    async start() {
      if (running || starting) {
        const err = new Error("already running") as Error & { status: number };
        err.status = 409;
        throw err;
      }
      starting = true;
      const hub = getHub();
      try {
        if (mode.kind === "fixture") {
          hub.phase("fixture");
          stopFixture = runFixture((utterance) => hub.commit(utterance));
          running = true;
          return;
        }
        const engine = selectEngine(mode.id);
        liveEngine = engine;
        await engine.start(
          {
            final: (utterance) => hub.commit(utterance),
            draft: (text) => hub.draft(text),
          },
          {
            source: sourceLang,
            phrases: phrases[sourceLang],
            pauseLength,
            forceSeal,
          },
        );
        hub.phase("live");
        running = true;
      } catch (err) {
        stopFixture?.();
        stopFixture = undefined;
        try {
          await liveEngine?.stop();
        } catch {
          /* ignore */
        }
        liveEngine = undefined;
        hub.phase("down");
        running = false;
        throw err;
      } finally {
        starting = false;
      }
    },

    async stop() {
      if (!running && !starting) return;
      stopFixture?.();
      stopFixture = undefined;
      try {
        await liveEngine?.stop();
      } catch {
        /* ignore */
      }
      liveEngine = undefined;
      running = false;
      starting = false;
      getHub().phase("down");
    },

    async setAudioDevice(id: string) {
      const devices = await listAudioDevices();
      if (!devices.some((device) => device.id === id)) {
        const err = new Error(`unknown audio device ${id}`) as Error & {
          status: number;
        };
        err.status = 400;
        throw err;
      }
      const wasRunning = running;
      if (wasRunning) {
        await control.stop();
      }
      process.env.AUDIO_DEVICE = id;
      if (wasRunning) {
        await control.start();
      }
    },

    async setModel(id: string) {
      let next: Mode;
      try {
        next = modeFromChoice(id);
      } catch (cause) {
        const err = new Error(
          cause instanceof Error ? cause.message : String(cause),
        ) as Error & { status: number };
        err.status = 400;
        throw err;
      }

      const wasRunning = running;
      if (wasRunning) {
        await control.stop();
      }

      mode = next;
      if (next.kind === "engine" && next.id === "azure") {
        process.env.ENGINE = "azure";
      } else if (next.kind === "engine" && next.id === "gemini") {
        process.env.ENGINE = "gemini";
        process.env.GEMINI_MODEL = id;
      }

      console.log(
        `engine set to ${engineLabel(mode)}${
          id !== AZURE_MODEL.id ? ` model=${id}` : ""
        }`,
      );

      if (wasRunning) {
        await control.start();
      }
    },

    async setSource(source: Lang) {
      if (!isLang(source)) {
        const err = new Error("source must be en or th") as Error & {
          status: number;
        };
        err.status = 400;
        throw err;
      }
      if (sourceLang === source) return;
      const wasRunning = running;
      if (wasRunning) {
        await control.stop();
      }
      sourceLang = source;
      console.log(`translate source set to ${sourceLang}`);
      if (wasRunning) {
        await control.start();
      }
    },

    /** Only Azure reads it, so only a live Azure session restarts. */
    async setPauseLength(next: PauseLength) {
      if (pauseLength === next) return;
      const restart = running && mode.kind === "engine" && mode.id === "azure";
      if (restart) {
        await control.stop();
      }
      pauseLength = next;
      console.log(`pause length set to ${pauseLength}`);
      if (restart) {
        await control.start();
      }
    },

    /** Only Azure reads it, so only a live Azure session restarts. */
    async setForceSeal(next: boolean) {
      if (forceSeal === next) return;
      const restart = running && mode.kind === "engine" && mode.id === "azure";
      if (restart) {
        await control.stop();
      }
      forceSeal = next;
      console.log(`force-seal ${forceSeal ? "on" : "off"}`);
      if (restart) {
        await control.start();
      }
    },

    async setPhrases(raw: unknown) {
      const next = parsePhraseLists(raw);
      await savePhraseLists(PHRASES_FILE, next);
      const changed = !sameList(phrases[sourceLang], next[sourceLang]);
      phrases = next;
      console.log(
        `phrases saved (en ${next.en.length}, th ${next.th.length})`,
      );
      if (running && phrasesApply() && changed) {
        await control.stop();
        await control.start();
      }
    },

    async handle(req, res, url) {
      if (!url.pathname.startsWith("/api/")) return false;

      try {
        if (req.method === "GET" && url.pathname === "/api/control") {
          sendJson(res, 200, control.state());
          return true;
        }

        if (req.method === "POST" && url.pathname === "/api/control/start") {
          const body = await readJsonBody(req);
          if (
            typeof body === "object" &&
            body !== null &&
            "source" in body &&
            isLang((body as { source: unknown }).source)
          ) {
            sourceLang = (body as { source: Lang }).source;
          }
          if (
            typeof body === "object" &&
            body !== null &&
            "pauseLength" in body &&
            isPauseLength(body.pauseLength)
          ) {
            pauseLength = body.pauseLength;
          }
          if (
            typeof body === "object" &&
            body !== null &&
            "forceSeal" in body &&
            typeof body.forceSeal === "boolean"
          ) {
            forceSeal = body.forceSeal;
          }
          await control.start();
          sendJson(res, 200, control.state());
          return true;
        }

        if (req.method === "POST" && url.pathname === "/api/direction") {
          const body = await readJsonBody(req);
          const source =
            typeof body === "object" &&
            body !== null &&
            "source" in body &&
            isLang((body as { source: unknown }).source)
              ? (body as { source: Lang }).source
              : null;
          if (!source) {
            sendJson(res, 400, { error: "source must be en or th" });
            return true;
          }
          await control.setSource(source);
          sendJson(res, 200, control.state());
          return true;
        }

        if (req.method === "POST" && url.pathname === "/api/pause-length") {
          const body = await readJsonBody(req);
          if (
            typeof body !== "object" ||
            body === null ||
            !("pauseLength" in body) ||
            !isPauseLength(body.pauseLength)
          ) {
            sendJson(res, 400, { error: "pauseLength must be normal or short" });
            return true;
          }
          await control.setPauseLength(body.pauseLength);
          sendJson(res, 200, control.state());
          return true;
        }

        if (req.method === "POST" && url.pathname === "/api/force-seal") {
          const body = await readJsonBody(req);
          if (
            typeof body !== "object" ||
            body === null ||
            !("forceSeal" in body) ||
            typeof body.forceSeal !== "boolean"
          ) {
            sendJson(res, 400, { error: "forceSeal must be true or false" });
            return true;
          }
          await control.setForceSeal(body.forceSeal);
          sendJson(res, 200, control.state());
          return true;
        }

        if (req.method === "POST" && url.pathname === "/api/control/stop") {
          await control.stop();
          sendJson(res, 200, control.state());
          return true;
        }

        if (req.method === "GET" && url.pathname === "/api/phrases") {
          sendJson(res, 200, { phrases, enabled: phrasesApply() });
          return true;
        }

        if (req.method === "PUT" && url.pathname === "/api/phrases") {
          // 500 Thai phrases × 200 chars × 3 UTF-8 bytes per list, plus JSON.
          await control.setPhrases(await readJsonBody(req, 1_000_000));
          sendJson(res, 200, {
            phrases,
            enabled: phrasesApply(),
            control: control.state(),
          });
          return true;
        }

        if (req.method === "GET" && url.pathname === "/api/audio/devices") {
          const devices = await listAudioDevices();
          sendJson(res, 200, {
            devices,
            current: currentAudioDeviceId(),
          });
          return true;
        }

        if (req.method === "POST" && url.pathname === "/api/audio/device") {
          const body = await readJsonBody(req);
          const id =
            typeof body === "object" &&
            body !== null &&
            "id" in body &&
            typeof (body as { id: unknown }).id === "string"
              ? (body as { id: string }).id.trim()
              : "";
          if (id.length === 0) {
            sendJson(res, 400, { error: "id required" });
            return true;
          }
          await control.setAudioDevice(id);
          sendJson(res, 200, {
            devices: await listAudioDevices(),
            current: currentAudioDeviceId(),
            control: control.state(),
          });
          return true;
        }

        if (req.method === "GET" && url.pathname === "/api/models") {
          const engine = engineLabel(mode);
          sendJson(res, 200, {
            models: listEngineChoices(),
            current: currentChoiceForMode(mode),
            engine,
          });
          return true;
        }

        if (req.method === "POST" && url.pathname === "/api/model") {
          const body = await readJsonBody(req);
          const id =
            typeof body === "object" &&
            body !== null &&
            "id" in body &&
            typeof (body as { id: unknown }).id === "string"
              ? (body as { id: string }).id.trim()
              : "";
          if (id.length === 0) {
            sendJson(res, 400, { error: "id required" });
            return true;
          }
          await control.setModel(id);
          const engine = engineLabel(mode);
          sendJson(res, 200, {
            models: listEngineChoices(),
            current: currentChoiceForMode(mode),
            engine,
            control: control.state(),
          });
          return true;
        }

        sendJson(res, 404, { error: "not found" });
        return true;
      } catch (err) {
        const status =
          err &&
          typeof err === "object" &&
          "status" in err &&
          typeof (err as { status: unknown }).status === "number"
            ? (err as { status: number }).status
            : 500;
        sendJson(res, status, {
          error: err instanceof Error ? err.message : String(err),
        });
        return true;
      }
    },
  };

  return control;
}
