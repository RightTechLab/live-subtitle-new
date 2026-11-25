import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { Control } from "./control.ts";
import type { Utterance } from "./engine.ts";
import type { BothLangs } from "./engine.ts";
import {
  draft as draftEvent,
  encode,
  level as levelEvent,
  seal,
  status,
  type BoardEvent,
  type Phase,
} from "./shared/board-event.ts";

export type Hub = {
  commit(utterance: Utterance): void;
  /** Push / clear the live open paragraph (desk only). */
  draft(text: BothLangs | null): void;
  /** Mic RMS (0..1) for the desk meter; throttled to 10 per second. */
  level(value: number): void;
  phase(phase: Phase): void;
  getPhase(): Phase;
  listen(port: number, host: string): Promise<void>;
  close(): Promise<void>;
};

type Client = {
  send(data: string): void;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOARD_ROOT = path.resolve(__dirname, "../dist/board");
const FOH_ROOT = path.resolve(__dirname, "../dist/foh");
const LEVEL_INTERVAL_MS = 100;

function contentType(filePath: string): string {
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  if (filePath.endsWith(".png")) return "image/png";
  if (filePath.endsWith(".ico")) return "image/x-icon";
  return "application/octet-stream";
}

function sendFile(
  res: http.ServerResponse,
  filePath: string,
  statusCode = 200,
  extraHeaders?: Record<string, string>,
): void {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    res.writeHead(statusCode, {
      "Content-Type": contentType(filePath),
      ...extraHeaders,
    });
    res.end(data);
  });
}

export function createHub(opts: { control: Control }): Hub {
  const { control } = opts;
  let nextSeq = 0;
  let currentPhase: Phase = "down";
  let lastLevelAt = 0;
  const clients = new Set<Client>();
  let server: http.Server | undefined;
  let wss: WebSocketServer | undefined;

  function broadcast(event: BoardEvent): void {
    const raw = encode(event);
    for (const client of clients) {
      try {
        client.send(raw);
      } catch {
        clients.delete(client);
      }
    }
  }

  function attach(socket: WebSocket): void {
    const client: Client = {
      send(data) {
        if (socket.readyState === socket.OPEN) {
          socket.send(data);
        }
      },
    };
    clients.add(client);
    client.send(encode(status(currentPhase)));
    const detach = () => {
      clients.delete(client);
    };
    socket.on("close", detach);
    socket.on("error", detach);
  }

  return {
    commit(utterance) {
      nextSeq += 1;
      broadcast(
        seal({
          seq: nextSeq,
          source: utterance.source,
          text: utterance.text,
        }),
      );
      broadcast(draftEvent(null));
    },

    draft(text) {
      broadcast(draftEvent(text));
    },

    level(value) {
      const now = Date.now();
      if (now - lastLevelAt < LEVEL_INTERVAL_MS) return;
      lastLevelAt = now;
      broadcast(levelEvent(value));
    },

    phase(next) {
      currentPhase = next;
      broadcast(status(next));
    },

    getPhase() {
      return currentPhase;
    },

    listen(port, host) {
      return new Promise((resolve, reject) => {
        server = http.createServer((req, res) => {
          const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

          void (async () => {
            if (await control.handle(req, res, url)) return;

            if (url.pathname === "/") {
              sendFile(res, path.join(FOH_ROOT, "index.html"));
              return;
            }

            if (url.pathname === "/foh.js") {
              sendFile(res, path.join(FOH_ROOT, "foh.js"));
              return;
            }

            if (url.pathname === "/foh.css") {
              sendFile(res, path.join(FOH_ROOT, "foh.css"));
              return;
            }

            if (url.pathname === "/favicon.svg") {
              sendFile(res, path.join(FOH_ROOT, "favicon.svg"), 200, {
                "Cache-Control": "no-cache",
              });
              return;
            }

            if (url.pathname === "/favicon.ico") {
              sendFile(res, path.join(FOH_ROOT, "favicon.ico"), 200, {
                "Cache-Control": "no-cache",
              });
              return;
            }

            if (url.pathname === "/apple-touch-icon.png") {
              sendFile(res, path.join(FOH_ROOT, "apple-touch-icon.png"), 200, {
                "Cache-Control": "no-cache",
              });
              return;
            }

            if (url.pathname === "/board") {
              sendFile(res, path.join(BOARD_ROOT, "index.html"));
              return;
            }

            if (url.pathname === "/board.js") {
              sendFile(res, path.join(BOARD_ROOT, "board.js"));
              return;
            }

            if (url.pathname === "/board.css") {
              sendFile(res, path.join(BOARD_ROOT, "board.css"));
              return;
            }

            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not found");
          })().catch((err) => {
            if (!res.headersSent) {
              res.writeHead(500, {
                "Content-Type": "text/plain; charset=utf-8",
              });
              res.end(err instanceof Error ? err.message : String(err));
            }
          });
        });

        wss = new WebSocketServer({ noServer: true });

        server.on("upgrade", (req, socket, head) => {
          const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
          if (url.pathname !== "/ws") {
            socket.destroy();
            return;
          }
          wss!.handleUpgrade(req, socket, head, (ws) => {
            attach(ws);
          });
        });

        server.once("error", reject);
        server.listen(port, host, () => resolve());
      });
    },

    close() {
      return new Promise((resolve) => {
        clients.clear();
        if (wss) {
          for (const socket of wss.clients) {
            try {
              socket.terminate();
            } catch {
              /* ignore */
            }
          }
        }
        const finish = () => {
          if (!server) {
            resolve();
            return;
          }
          server.closeAllConnections();
          server.close(() => resolve());
        };
        if (wss) {
          wss.close(() => finish());
        } else {
          finish();
        }
      });
    },
  };
}
