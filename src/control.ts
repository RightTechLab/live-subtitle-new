import type { IncomingMessage, ServerResponse } from "node:http";
import {
  currentAudioDeviceId,
  listAudioDevices,
} from "./audio.ts";
import type { TranslationEngine } from "./engine.ts";
import type { Mode } from "./engines/index.ts";
import { selectEngine } from "./engines/index.ts";
import { runFixture } from "./fixture.ts";
import type { Hub } from "./hub.ts";
import {
  currentGeminiModel,
  isKnownGeminiModel,
  listGeminiModels,
} from "./models.ts";

export type ControlState = {
  running: boolean;
  phase: "fixture" | "live" | "down";
  engine: "fixture" | "gemini" | "azure";
  audioDevice: string;
  model: string;
};

export type Control = {
  state(): ControlState;
  start(): Promise<void>;
  stop(): Promise<void>;
  setAudioDevice(id: string): Promise<void>;
  setModel(id: string): Promise<void>;
  handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean>;
};

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      if (chunks.reduce((n, c) => n + c.length, 0) > 64_000) {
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

export function createControl(opts: {
  getHub: () => Hub;
  mode: Mode;
}): Control {
  const { getHub, mode } = opts;
  let running = false;
  let starting = false;
  let stopFixture: (() => void) | undefined;
  let liveEngine: TranslationEngine | undefined;

  const control: Control = {
    state() {
      return {
        running,
        phase: getHub().getPhase(),
        engine: engineLabel(mode),
        audioDevice: currentAudioDeviceId(),
        model: currentGeminiModel(),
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
        await engine.start((utterance) => hub.commit(utterance));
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
      if (!isKnownGeminiModel(id)) {
        const err = new Error(`unknown model ${id}`) as Error & {
          status: number;
        };
        err.status = 400;
        throw err;
      }
      const wasRunning = running;
      if (wasRunning) {
        await control.stop();
      }
      process.env.GEMINI_MODEL = id;
      if (wasRunning) {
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
          await control.start();
          sendJson(res, 200, control.state());
          return true;
        }

        if (req.method === "POST" && url.pathname === "/api/control/stop") {
          await control.stop();
          sendJson(res, 200, control.state());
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
          sendJson(res, 200, {
            models: listGeminiModels(),
            current: currentGeminiModel(),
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
          sendJson(res, 200, {
            models: listGeminiModels(),
            current: currentGeminiModel(),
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
