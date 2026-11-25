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

const MAX_CARDS = 4;
/** The current card may shrink to this share of its CSS size before the top clips. */
const FIT_FLOOR = 0.5;

let lang: Lang;
try {
  lang = readLang(location.search);
} catch (err) {
  showFatal(err instanceof ProtocolError ? err.message : "Invalid lang");
  throw err;
}

document.documentElement.lang = lang;
let board: Board = emptyBoard(lang);

/**
 * Keep the current card whole: drop older cards first, then shrink the
 * current card toward FIT_FLOOR. Past the floor the top clips under a fade.
 */
function fit(): void {
  const current = cardsEl.lastElementChild;
  if (!(current instanceof HTMLElement)) return;
  current.style.fontSize = "";
  cardsEl.dataset.clipped = "false";
  const room = cardsEl.clientHeight;
  const top = cardsEl.getBoundingClientRect().top;
  for (
    let oldest = cardsEl.firstElementChild;
    oldest &&
    oldest !== current &&
    oldest.getBoundingClientRect().top < top - 0.5;
    oldest = cardsEl.firstElementChild
  ) {
    oldest.remove();
  }
  if (current.offsetHeight <= room) return;

  const max = parseFloat(getComputedStyle(current).fontSize);
  let lo = max * FIT_FLOOR;
  let hi = max;
  current.style.fontSize = `${lo}px`;
  if (current.offsetHeight > room) {
    cardsEl.dataset.clipped = "true";
    return;
  }
  while (hi - lo > 0.5) {
    const mid = (lo + hi) / 2;
    current.style.fontSize = `${mid}px`;
    if (current.offsetHeight <= room) lo = mid;
    else hi = mid;
  }
  current.style.fontSize = `${lo}px`;
}

function paint(next: Board): void {
  if (next.phase === "live") {
    chromeEl.hidden = true;
  } else {
    chromeEl.hidden = false;
    chromeEl.dataset.phase = next.phase;
    chromeEl.textContent = next.phase === "fixture" ? "Rehearsal" : "Down";
  }

  const list = document.createDocumentFragment();
  for (const card of next.cards.slice(-MAX_CARDS)) {
    const item = document.createElement("li");
    item.dataset.seq = String(card.seq);
    item.textContent = card.text;
    list.append(item);
  }
  list.lastElementChild?.classList.add("current");
  cardsEl.replaceChildren(list);
  fit();
}

// Going full-screen or loading the Thai font changes what fits.
new ResizeObserver(() => paint(board)).observe(cardsEl);
void document.fonts.ready.then(() => paint(board));
paint(board);

function connect(): void {
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(
    `${protocol}://${location.host}/ws?lang=${lang}`,
  );

  socket.addEventListener("message", (message) => {
    try {
      const event = decode(String(message.data));
      // The desk mic meter ticks 10×/s; nothing on a board changes.
      if (event.kind === "level") return;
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
