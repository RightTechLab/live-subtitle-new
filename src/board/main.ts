import {
  apply,
  decode,
  emptyBoard,
  readLang,
  type Board,
  type Lang,
  ProtocolError,
} from "../shared/board-event.ts";

function requireElement<T extends Element>(
  id: string,
  guard: (node: Element) => node is T,
): T {
  const node = document.getElementById(id);
  if (!node || !guard(node)) {
    throw new Error(`board DOM node missing: #${id}`);
  }
  return node;
}

function showFatal(message: string): void {
  document.body.replaceChildren();
  const err = document.createElement("p");
  err.id = "error";
  err.textContent = message;
  document.body.append(err);
}

const chromeEl = requireElement(
  "chrome",
  (node): node is HTMLElement => node instanceof HTMLElement,
);
const cardsEl = requireElement(
  "cards",
  (node): node is HTMLOListElement => node instanceof HTMLOListElement,
);

let lang: Lang;
try {
  lang = readLang(location.search);
} catch (err) {
  showFatal(err instanceof ProtocolError ? err.message : "Invalid lang");
  throw err;
}

document.documentElement.lang = lang;
let board: Board = emptyBoard(lang);

function paint(next: Board): void {
  if (next.phase === "live") {
    chromeEl.hidden = true;
  } else {
    chromeEl.hidden = false;
    chromeEl.dataset.phase = next.phase;
    chromeEl.textContent = next.phase === "fixture" ? "Rehearsal" : "Down";
  }

  const visible = next.cards.slice(-4);
  const list = document.createDocumentFragment();
  for (const [index, card] of visible.entries()) {
    const item = document.createElement("li");
    item.dataset.seq = String(card.seq);
    item.textContent = card.text;
    if (index === visible.length - 1) item.className = "current";
    list.append(item);
  }
  cardsEl.replaceChildren(list);
}

paint(board);

function connect(): void {
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(
    `${protocol}://${location.host}/ws?lang=${lang}`,
  );

  socket.addEventListener("message", (message) => {
    try {
      const event = decode(String(message.data));
      board = apply(board, event);
      paint(board);
    } catch {
      // Skip a bad frame; keep the locked cards on screen.
    }
  });

  socket.addEventListener("close", () => {
    chromeEl.hidden = false;
    chromeEl.dataset.phase = "down";
    chromeEl.textContent = "Reconnecting";
    window.setTimeout(connect, 1000);
  });
}

connect();
