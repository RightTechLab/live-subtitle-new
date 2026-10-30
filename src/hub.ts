import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { Utterance } from "./engine.ts";
import {
  encode,
  parseLang,
  seal,
  status,
  type BoardEvent,
  type Phase,
} from "./shared/board-event.ts";

export type Hub = {
  commit(utterance: Utterance): void;
  phase(phase: Phase): void;
  listen(port: number, host: string): Promise<void>;
  close(): Promise<void>;
};

type Client = {
  send(data: string): void;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOARD_ROOT = path.resolve(__dirname, "../dist/board");

function contentType(filePath: string): string {
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  return "application/octet-stream";
}

function sendFile(
  res: http.ServerResponse,
  filePath: string,
  statusCode = 200,
): void {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    res.writeHead(statusCode, { "Content-Type": contentType(filePath) });
    res.end(data);
  });
}

export function createHub(): Hub {
  let nextSeq = 0;
  let currentPhase: Phase = "down";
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
    },

    phase(next) {
      currentPhase = next;
      broadcast(status(next));
    },

    listen(port, host) {
      return new Promise((resolve, reject) => {
        server = http.createServer((req, res) => {
          const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

          if (url.pathname === "/") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(
              `<!doctype html><meta charset="utf-8"><title>Stage boards</title>
<p>Open the kiosk URLs:</p>
<ul>
<li><a href="/board?lang=en">/board?lang=en</a></li>
<li><a href="/board?lang=th">/board?lang=th</a></li>
</ul>`,
            );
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
        });

        wss = new WebSocketServer({ noServer: true });

        server.on("upgrade", (req, socket, head) => {
          const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
          if (url.pathname !== "/ws") {
            socket.destroy();
            return;
          }
          const lang = parseLang(url.searchParams.get("lang"));
          if (!lang) {
            socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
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
        for (const client of clients) {
          clients.delete(client);
        }
        const finish = () => {
          if (!server) {
            resolve();
            return;
          }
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
