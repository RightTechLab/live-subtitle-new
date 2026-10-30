import { decode, type Phase } from "../shared/board-event.ts";

type ControlState = {
  running: boolean;
  phase: string;
  engine: string;
  audioDevice: string;
  model: string;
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
};

const deskEl = document.querySelector(".desk") as HTMLElement;
const paneEn = document.getElementById("pane-en") as HTMLElement;
const paneTh = document.getElementById("pane-th") as HTMLElement;
const micBtn = document.getElementById("mic") as HTMLButtonElement;
const deviceSelect = document.getElementById("device") as HTMLSelectElement;
const modelSelect = document.getElementById("model") as HTMLSelectElement;
const themeBtn = document.getElementById("theme") as HTMLButtonElement;
const langPill = document.getElementById("lang-pill") as HTMLButtonElement;
const langPillText = document.getElementById("lang-pill-text") as HTMLSpanElement;
const statusEl = document.getElementById("status") as HTMLParagraphElement;
const errorEl = document.getElementById("error") as HTMLParagraphElement;

let busy = false;
let running = false;
let desk: DeskState = { phase: "down", blocks: [] };
let order: "en-th" | "th-en" = "en-th";

function theme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function paintThemeButton(): void {
  themeBtn.textContent = theme() === "dark" ? "Light" : "Dark";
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

function paintMic(state: ControlState): void {
  running = state.running;
  micBtn.classList.toggle("live", state.running);
  micBtn.setAttribute(
    "aria-label",
    state.running ? "Stop translation" : "Start translation",
  );
  micBtn.title = state.running ? "Stop" : "Start";
  micBtn.disabled = busy;
  deviceSelect.disabled = busy;
  modelSelect.disabled = busy;
  showStatus(
    state.running
      ? `${state.model} · ${state.phase} · mic ${state.audioDevice}`
      : `${state.model} · idle · mic ${state.audioDevice}`,
  );
}

function blockNode(text: string, seq: number): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "block";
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
  paneEn.replaceChildren(enFrag);
  paneTh.replaceChildren(thFrag);
  paneEn.scrollTop = paneEn.scrollHeight;
  paneTh.scrollTop = paneTh.scrollHeight;
}

function clearDesk(): void {
  desk = { phase: "down", blocks: [] };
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
    const last = desk.blocks.at(-1)?.seq ?? 0;
    if (event.seq === last) return;
    const next: DeskBlock = {
      seq: event.seq,
      en: event.text.en,
      th: event.text.th,
    };
    if (event.seq < last) {
      desk = { ...desk, blocks: [next] };
    } else {
      desk = { ...desk, blocks: [...desk.blocks, next] };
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

function fillDevices(payload: DevicesPayload): void {
  const fragment = document.createDocumentFragment();
  for (const device of payload.devices) {
    const option = document.createElement("option");
    option.value = device.id;
    option.textContent = `${device.id}: ${device.name}`;
    if (device.id === payload.current) option.selected = true;
    fragment.append(option);
  }
  deviceSelect.replaceChildren(fragment);
  if (payload.devices.length === 0) {
    const option = document.createElement("option");
    option.value = payload.current;
    option.textContent = `${payload.current}: (no devices listed)`;
    deviceSelect.append(option);
  }
}

function fillModels(payload: ModelsPayload): void {
  const fragment = document.createDocumentFragment();
  for (const model of payload.models) {
    const option = document.createElement("option");
    option.value = model.id;
    option.textContent = model.label;
    if (model.id === payload.current) option.selected = true;
    fragment.append(option);
  }
  modelSelect.replaceChildren(fragment);
}

async function refresh(): Promise<void> {
  const [state, devices, models] = await Promise.all([
    api<ControlState>("/api/control"),
    api<DevicesPayload>("/api/audio/devices"),
    api<ModelsPayload>("/api/models"),
  ]);
  fillDevices(devices);
  fillModels(models);
  paintMic(state);
  if (!state.running && state.phase === "down" && desk.blocks.length > 0) {
    // Keep last session visible until next Start; Start clears via stop path.
  }
}

async function withBusy(action: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  micBtn.disabled = true;
  deviceSelect.disabled = true;
  modelSelect.disabled = true;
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
      paintMic({
        running: false,
        phase: "down",
        engine: "?",
        audioDevice: deviceSelect.value || "0",
        model: modelSelect.value || "?",
      });
    }
  }
}

function paintOrder(): void {
  deskEl.dataset.order = order;
  langPillText.textContent =
    order === "en-th" ? "English → Thai" : "Thai → English";
}

function copyPane(lang: "en" | "th"): void {
  const lines = desk.blocks.map((block) => block[lang]);
  void navigator.clipboard.writeText(lines.join("\n\n")).catch(() => {
    showError("Clipboard unavailable");
  });
}

themeBtn.addEventListener("click", () => {
  setTheme(theme() === "dark" ? "light" : "dark");
});

micBtn.addEventListener("click", () => {
  void withBusy(async () => {
    if (running) {
      await api("/api/control/stop", { method: "POST" });
      clearDesk();
    } else {
      clearDesk();
      await api("/api/control/start", { method: "POST" });
    }
  });
});

deviceSelect.addEventListener("change", () => {
  const id = deviceSelect.value;
  void withBusy(async () => {
    await api("/api/audio/device", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  });
});

modelSelect.addEventListener("change", () => {
  const id = modelSelect.value;
  void withBusy(async () => {
    await api("/api/model", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  });
});

langPill.addEventListener("click", () => {
  order = order === "en-th" ? "th-en" : "en-th";
  paintOrder();
});

for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  btn.addEventListener("click", () => {
    const lang = btn.dataset.copy;
    if (lang === "en" || lang === "th") copyPane(lang);
  });
}

paintThemeButton();
paintOrder();
connect();
void refresh().catch((err) => {
  showError(err instanceof Error ? err.message : String(err));
});
