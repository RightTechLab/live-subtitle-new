import { decode, type Phase } from "../shared/board-event.ts";

type ControlState = {
  running: boolean;
  phase: string;
  engine: string;
  audioDevice: string;
  model: string;
  source?: string;
};

type DevicesPayload = {
  devices: { id: string; name: string }[];
  current: string;
};

type ModelsPayload = {
  models: { id: string; label: string }[];
  current: string;
};

type DeskBlock = {
  seq: number;
  en: string;
  th: string;
};

type DeskState = {
  phase: Phase;
  blocks: DeskBlock[];
  /** Live open paragraph (grows until sealed). */
  draft: { en: string; th: string } | null;
};

type Lang = "en" | "th";
type Screen = "setup" | "session";

const deskEl = document.querySelector(".desk") as HTMLElement;
const paneEn = document.getElementById("pane-en") as HTMLElement;
const paneTh = document.getElementById("pane-th") as HTMLElement;
const micSetup = document.getElementById("mic-setup") as HTMLButtonElement;
const micSession = document.getElementById("mic-session") as HTMLButtonElement;
const deviceSetup = document.getElementById("device-setup") as HTMLSelectElement;
const deviceSession = document.getElementById(
  "device-session",
) as HTMLSelectElement;
const modelSetup = document.getElementById("model-setup") as HTMLSelectElement;
const modelSession = document.getElementById(
  "model-session",
) as HTMLSelectElement;
const themeBtn = document.getElementById("theme") as HTMLButtonElement;
const langPill = document.getElementById("lang-pill") as HTMLButtonElement;
const langPillText = document.getElementById(
  "lang-pill-text",
) as HTMLSpanElement;
const langLeft = document.getElementById("lang-left") as HTMLSelectElement;
const langRight = document.getElementById("lang-right") as HTMLSelectElement;
const swapBtn = document.getElementById("swap") as HTMLButtonElement;
const statusEl = document.getElementById("status") as HTMLParagraphElement;
const errorEl = document.getElementById("error") as HTMLParagraphElement;
const setupEl = document.getElementById("setup") as HTMLElement;
const sessionEl = document.getElementById("session") as HTMLElement;

let busy = false;
let running = false;
let desk: DeskState = { phase: "down", blocks: [], draft: null };
let order: "en-th" | "th-en" = "en-th";

function theme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function paintThemeButton(): void {
  themeBtn.title = theme() === "dark" ? "Switch to light" : "Switch to dark";
  themeBtn.setAttribute(
    "aria-label",
    theme() === "dark" ? "Switch to light theme" : "Switch to dark theme",
  );
}

function setTheme(next: "light" | "dark"): void {
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("foh-theme", next);
  } catch {
    /* ignore */
  }
  paintThemeButton();
}

function showError(message: string | null): void {
  if (!message) {
    errorEl.hidden = true;
    errorEl.textContent = "";
    return;
  }
  errorEl.hidden = false;
  errorEl.textContent = message;
}

function showStatus(message: string | null): void {
  if (!message) {
    statusEl.hidden = true;
    statusEl.textContent = "";
    return;
  }
  statusEl.hidden = false;
  statusEl.textContent = message;
}

function paintScreen(nextRunning: boolean): void {
  running = nextRunning;
  const screen: Screen = nextRunning ? "session" : "setup";
  document.body.dataset.screen = screen;
  setupEl.hidden = screen !== "setup";
  sessionEl.hidden = screen !== "session";
  micSetup.disabled = busy || nextRunning;
  micSession.disabled = busy || !nextRunning;
  deviceSetup.disabled = busy;
  deviceSession.disabled = busy;
  modelSetup.disabled = busy || nextRunning;
  modelSession.disabled = busy || nextRunning;
}

function paintControl(state: ControlState): void {
  paintScreen(state.running);
  showStatus(
    state.running
      ? `${state.model} · ${state.phase} · mic ${state.audioDevice}`
      : null,
  );
}

function blockNode(
  text: string,
  seq: number | "draft",
  live = false,
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = live ? "block draft" : "block";
  wrap.dataset.seq = String(seq);
  const accent = document.createElement("span");
  accent.className = "accent";
  accent.setAttribute("aria-hidden", "true");
  const p = document.createElement("p");
  p.textContent = text;
  wrap.append(accent, p);
  return wrap;
}

function paintDesk(): void {
  const enFrag = document.createDocumentFragment();
  const thFrag = document.createDocumentFragment();
  for (const block of desk.blocks) {
    enFrag.append(blockNode(block.en, block.seq));
    thFrag.append(blockNode(block.th, block.seq));
  }
  if (desk.draft) {
    enFrag.append(blockNode(desk.draft.en, "draft", true));
    thFrag.append(blockNode(desk.draft.th, "draft", true));
  }
  paneEn.replaceChildren(enFrag);
  paneTh.replaceChildren(thFrag);
  paneEn.scrollTop = paneEn.scrollHeight;
  paneTh.scrollTop = paneTh.scrollHeight;
}

function clearDesk(): void {
  desk = { phase: "down", blocks: [], draft: null };
  paintDesk();
}

function applyEvent(raw: string): void {
  try {
    const event = decode(raw);
    if (event.kind === "status") {
      desk = { ...desk, phase: event.phase };
      if (event.phase === "down") {
        clearDesk();
      }
      return;
    }
    if (!running) return;
    if (event.kind === "draft") {
      desk = {
        ...desk,
        draft: event.text
          ? { en: event.text.en, th: event.text.th }
          : null,
      };
      paintDesk();
      return;
    }
    const last = desk.blocks.at(-1)?.seq ?? 0;
    if (event.seq === last) return;
    const next: DeskBlock = {
      seq: event.seq,
      en: event.text.en,
      th: event.text.th,
    };
    if (event.seq < last) {
      desk = { ...desk, blocks: [next], draft: null };
    } else {
      desk = { ...desk, blocks: [...desk.blocks, next], draft: null };
    }
    paintDesk();
  } catch {
    // Skip a bad frame.
  }
}

function connect(): void {
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${protocol}://${location.host}/ws?lang=en`);

  socket.addEventListener("message", (message) => {
    applyEvent(String(message.data));
  });

  socket.addEventListener("close", () => {
    window.setTimeout(connect, 1000);
  });
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return body;
}

function fillSelect(
  select: HTMLSelectElement,
  options: { id: string; label: string }[],
  current: string,
): void {
  const fragment = document.createDocumentFragment();
  for (const option of options) {
    const node = document.createElement("option");
    node.value = option.id;
    node.textContent = option.label;
    if (option.id === current) node.selected = true;
    fragment.append(node);
  }
  select.replaceChildren(fragment);
}

function fillDevices(payload: DevicesPayload): void {
  const options =
    payload.devices.length > 0
      ? payload.devices.map((device) => ({
          id: device.id,
          label: `${device.id}: ${device.name}`,
        }))
      : [{ id: payload.current, label: `${payload.current}: (none listed)` }];
  fillSelect(deviceSetup, options, payload.current);
  fillSelect(deviceSession, options, payload.current);
}

function fillModels(payload: ModelsPayload): void {
  const options = payload.models.map((model) => ({
    id: model.id,
    label: model.label,
  }));
  fillSelect(modelSetup, options, payload.current);
  fillSelect(modelSession, options, payload.current);
  modelSetup.disabled = busy || running;
  modelSession.disabled = busy || running;
}

function syncPair(
  from: HTMLSelectElement,
  to: HTMLSelectElement,
): void {
  to.value = from.value;
}

async function refresh(): Promise<void> {
  const [state, devices, models] = await Promise.all([
    api<ControlState>("/api/control"),
    api<DevicesPayload>("/api/audio/devices"),
    api<ModelsPayload>("/api/models"),
  ]);
  fillDevices(devices);
  fillModels(models);
  paintControl(state);
}

async function withBusy(action: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  paintScreen(running);
  showError(null);
  try {
    await action();
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    busy = false;
    try {
      await refresh();
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
      paintControl({
        running: false,
        phase: "down",
        engine: "?",
        audioDevice: deviceSetup.value || "0",
        model: modelSetup.value || "?",
        source: sourceFromOrder(),
      });
    }
  }
}

function paintOrder(): void {
  deskEl.dataset.order = order;
  langPillText.textContent =
    order === "en-th" ? "English → Thai" : "Thai → English";
  if (order === "en-th") {
    langLeft.value = "en";
    langRight.value = "th";
  } else {
    langLeft.value = "th";
    langRight.value = "en";
  }
}

function syncLangPair(changed: "left" | "right"): void {
  const left = langLeft.value as Lang;
  const right = langRight.value as Lang;
  if (left === right) {
    if (changed === "left") {
      langRight.value = left === "en" ? "th" : "en";
    } else {
      langLeft.value = right === "en" ? "th" : "en";
    }
  }
  order =
    langLeft.value === "en" && langRight.value === "th" ? "en-th" : "th-en";
  paintOrder();
}

function copyPane(lang: "en" | "th"): void {
  const lines = desk.blocks.map((block) => block[lang]);
  void navigator.clipboard.writeText(lines.join("\n\n")).catch(() => {
    showError("Clipboard unavailable");
  });
}

function sourceFromOrder(): Lang {
  return order === "th-en" ? "th" : "en";
}

async function pushDirection(): Promise<void> {
  await api("/api/direction", {
    method: "POST",
    body: JSON.stringify({ source: sourceFromOrder() }),
  });
}

function startSession(): void {
  void withBusy(async () => {
    // Sync Engine dropdown → server mode before Start (avoids blank fixture
    // when the UI shows Azure/Gemini but mode was still rehearsal).
    const engineId = modelSetup.value;
    if (engineId) {
      await api("/api/model", {
        method: "POST",
        body: JSON.stringify({ id: engineId }),
      });
    }
    clearDesk();
    // Fixed Azure source from FOH direction so interim drafts work.
    await api("/api/control/start", {
      method: "POST",
      body: JSON.stringify({ source: sourceFromOrder() }),
    });
  });
}

function stopSession(): void {
  void withBusy(async () => {
    await api("/api/control/stop", { method: "POST" });
    clearDesk();
  });
}

themeBtn.addEventListener("click", () => {
  setTheme(theme() === "dark" ? "light" : "dark");
});

micSetup.addEventListener("click", () => {
  if (!running) startSession();
});

micSession.addEventListener("click", () => {
  if (running) stopSession();
});

deviceSetup.addEventListener("change", () => {
  syncPair(deviceSetup, deviceSession);
  const id = deviceSetup.value;
  void withBusy(async () => {
    await api("/api/audio/device", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  });
});

deviceSession.addEventListener("change", () => {
  syncPair(deviceSession, deviceSetup);
  const id = deviceSession.value;
  void withBusy(async () => {
    await api("/api/audio/device", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  });
});

modelSetup.addEventListener("change", () => {
  syncPair(modelSetup, modelSession);
  const id = modelSetup.value;
  void withBusy(async () => {
    await api("/api/model", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  });
});

modelSession.addEventListener("change", () => {
  syncPair(modelSession, modelSetup);
  const id = modelSession.value;
  void withBusy(async () => {
    await api("/api/model", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  });
});

swapBtn.addEventListener("click", () => {
  order = order === "en-th" ? "th-en" : "en-th";
  paintOrder();
  if (running) {
    void withBusy(async () => {
      clearDesk();
      await pushDirection();
    });
  }
});

langLeft.addEventListener("change", () => {
  syncLangPair("left");
  if (running) {
    void withBusy(async () => {
      clearDesk();
      await pushDirection();
    });
  }
});
langRight.addEventListener("change", () => {
  syncLangPair("right");
  if (running) {
    void withBusy(async () => {
      clearDesk();
      await pushDirection();
    });
  }
});

langPill.addEventListener("click", () => {
  order = order === "en-th" ? "th-en" : "en-th";
  paintOrder();
  if (running) {
    void withBusy(async () => {
      clearDesk();
      await pushDirection();
    });
  }
});

for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  btn.addEventListener("click", () => {
    const lang = btn.dataset.copy;
    if (lang === "en" || lang === "th") copyPane(lang);
  });
}

paintThemeButton();
paintOrder();
paintScreen(false);
connect();
void refresh().catch((err) => {
  showError(err instanceof Error ? err.message : String(err));
});
