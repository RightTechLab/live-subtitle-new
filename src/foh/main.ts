import { decode } from "../shared/board-event.ts";

type ControlState = {
  running: boolean;
  phase: string;
  engine: string;
  audioDevice: string;
  model: string;
  source: Lang;
  pauseLength: PauseLength;
  forceSeal: boolean;
};

type DevicesPayload = {
  devices: { id: string; name: string }[];
  current: string;
};

type ModelsPayload = {
  models: { id: string; label: string }[];
  current: string;
};

type PhrasesPayload = {
  phrases: { en: string[]; th: string[] };
  /** Phrase lists bias the live engines; rehearsal ignores them. */
  enabled: boolean;
};

type DeskBlock = {
  seq: number;
  en: string;
  th: string;
};

type DeskState = {
  blocks: DeskBlock[];
  /** Live open paragraph (grows until sealed). */
  draft: { en: string; th: string } | null;
};

type Lang = "en" | "th";

/** Azure only: `short` seals blocks on shorter pauses. */
type PauseLength = "normal" | "short";

/** What the desk shows. The transcript lives in `desk`; `ended` keeps it. */
type View =
  | { kind: "setup" }
  | { kind: "connecting" }
  | { kind: "failed"; message: string }
  | { kind: "live" }
  | { kind: "ended" };

/** `split`: both languages side by side. `target`: the translation alone, stage-sized. */
type Layout = "split" | "target";

const LAYOUT_KEY = "foh-layout";
const PAUSE_KEY = "foh-pause-length";
const FORCE_SEAL_KEY = "foh-force-seal";
const TEXT_SIZE_KEY = "foh-text-size";
/** Caption scale (CSS `--caption-scale`), stepped by − / + in ⚙. */
const TEXT_SCALE = { min: 0.5, max: 3, step: 0.1 } as const;
const textSmaller = document.getElementById("text-smaller") as HTMLButtonElement;
const textBigger = document.getElementById("text-bigger") as HTMLButtonElement;
const textSizeValue = document.getElementById("text-size-value") as HTMLButtonElement;
const themeSelect = document.getElementById("theme-select") as HTMLSelectElement;
/** `AZURE_MODEL.id` in src/models.ts: the only engine that reads pause length and force-seal. */
const AZURE_ENGINE_ID = "azure-speech-translation";

/** Meter range in dBFS: room noise sits near the floor, loud speech near the ceiling. */
const METER_FLOOR_DB = -55;
const METER_CEIL_DB = -10;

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
const pauseSetup = document.getElementById("pause-setup") as HTMLSelectElement;
const pauseSession = document.getElementById(
  "pause-session",
) as HTMLSelectElement;
const forceSealSetup = document.getElementById("force-seal-setup") as HTMLSelectElement;
const forceSealSession = document.getElementById(
  "force-seal-session",
) as HTMLSelectElement;
const azureFields = [
  ...document.querySelectorAll<HTMLElement>("[data-azure-field]"),
];
const themeBtn = document.getElementById("theme") as HTMLButtonElement;
const layoutBtn = document.getElementById("layout") as HTMLButtonElement;
const barToggle = document.getElementById("bar-toggle") as HTMLButtonElement;
const langPill = document.getElementById("lang-pill") as HTMLButtonElement;
const langPillText = document.getElementById(
  "lang-pill-text",
) as HTMLSpanElement;
const langLeft = document.getElementById("lang-left") as HTMLSelectElement;
const langRight = document.getElementById("lang-right") as HTMLSelectElement;
const swapBtn = document.getElementById("swap") as HTMLButtonElement;
const errorEl = document.getElementById("error") as HTMLParagraphElement;
const setupEl = document.getElementById("setup") as HTMLElement;
const sessionEl = document.getElementById("session") as HTMLElement;
const overlayEl = document.getElementById("overlay") as HTMLElement;
const overlaySpinner = document.getElementById("overlay-spinner") as HTMLElement;
const overlayTitle = document.getElementById(
  "overlay-title",
) as HTMLParagraphElement;
const overlayDetail = document.getElementById(
  "overlay-detail",
) as HTMLParagraphElement;
const overlayActions = document.getElementById("overlay-actions") as HTMLElement;
const retryBtn = document.getElementById("retry") as HTMLButtonElement;
const resumeBtn = document.getElementById("resume") as HTMLButtonElement;
const endedEl = document.getElementById("ended") as HTMLElement;
const settingsPop = document.getElementById("settings") as HTMLElement;
const goBackButtons = [
  ...document.querySelectorAll<HTMLButtonElement>("[data-go-back]"),
];
const phrasesDialog = document.getElementById(
  "phrases-dialog",
) as HTMLDialogElement;
const phrasesForm = document.getElementById("phrases-form") as HTMLFormElement;
const phrasesEn = document.getElementById("phrases-en") as HTMLTextAreaElement;
const phrasesTh = document.getElementById("phrases-th") as HTMLTextAreaElement;
const phrasesCancel = document.getElementById(
  "phrases-cancel",
) as HTMLButtonElement;
const phrasesSave = document.getElementById("phrases-save") as HTMLButtonElement;
const phrasesButtons = [
  ...document.querySelectorAll<HTMLButtonElement>("[data-phrases-open]"),
];

let busy = false;
let view: View = { kind: "setup" };
let desk: DeskState = { blocks: [], draft: null };
let order: "en-th" | "th-en" = "en-th";
let phrases: PhrasesPayload = { phrases: { en: [], th: [] }, enabled: false };
let layout: Layout = savedLayout();
let pauseLength: PauseLength = savedPauseLength();
/** Azure force-seal: cut speech that runs past 8-12 s at a pause. */
let forceSeal = savedForceSeal();
/** Not saved: a refresh always brings the bar back. */
let barHidden = false;

/** Desk preferences live in localStorage, which throws in some private modes. */
function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* preference just won't persist */
  }
}

function savedLayout(): Layout {
  return recall(LAYOUT_KEY) === "target" ? "target" : "split";
}

function savedPauseLength(): PauseLength {
  return recall(PAUSE_KEY) === "short" ? "short" : "normal";
}

function setPauseLength(next: PauseLength): void {
  pauseLength = next;
  remember(PAUSE_KEY, next);
  paint();
}

function savedForceSeal(): boolean {
  return recall(FORCE_SEAL_KEY) !== "off";
}

function setForceSeal(next: boolean): void {
  forceSeal = next;
  remember(FORCE_SEAL_KEY, next ? "on" : "off");
  paint();
}

let textScale = 1;

/** Clamp to the allowed range and snap to whole steps (avoids 1.2000000002). */
function normalizeTextScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  const clamped = Math.min(TEXT_SCALE.max, Math.max(TEXT_SCALE.min, value));
  return Math.round(clamped / TEXT_SCALE.step) * TEXT_SCALE.step;
}

function savedTextScale(): number {
  const raw = recall(TEXT_SIZE_KEY);
  return raw === null ? 1 : normalizeTextScale(Number(raw));
}

function setTextScale(next: number): void {
  textScale = normalizeTextScale(next);
  document.documentElement.style.setProperty("--caption-scale", String(textScale));
  textSizeValue.textContent = `${Math.round(textScale * 100)}%`;
  textSmaller.disabled = textScale <= TEXT_SCALE.min + 1e-9;
  textBigger.disabled = textScale >= TEXT_SCALE.max - 1e-9;
  remember(TEXT_SIZE_KEY, String(textScale));
}

function setLayout(next: Layout): void {
  layout = next;
  remember(LAYOUT_KEY, next);
  paint();
}

function setBarHidden(next: boolean): void {
  barHidden = next;
  paint();
}

function theme(): "light" | "dark" {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === "dark" || chosen === "light") return chosen;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function paintThemeButton(): void {
  themeSelect.value = theme();
  themeBtn.title = theme() === "dark" ? "Switch to light" : "Switch to dark";
  themeBtn.setAttribute(
    "aria-label",
    theme() === "dark" ? "Switch to light theme" : "Switch to dark theme",
  );
}

function setTheme(next: "light" | "dark"): void {
  document.documentElement.dataset.theme = next;
  remember("foh-theme", next);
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

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Center text over the desk area, or null to show the caption panes. */
function overlayFor(
  current: View,
): { spinner: boolean; title: string; detail?: string } | null {
  switch (current.kind) {
    case "setup":
    case "ended":
      return null;
    case "connecting":
      return { spinner: true, title: "Connecting" };
    case "failed":
      return { spinner: false, title: "Couldn't connect", detail: current.message };
    case "live":
      return desk.blocks.length === 0 && desk.draft === null
        ? { spinner: false, title: "You can start speaking now..." }
        : null;
    default: {
      const _exhaustive: never = current;
      return _exhaustive;
    }
  }
}

/** Perceptual meter fill (0..1) from linear RMS: speech spans most of the dB range. */
function meterFill(rms: number): number {
  if (rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  const fill = (db - METER_FLOOR_DB) / (METER_CEIL_DB - METER_FLOOR_DB);
  return Math.min(1, Math.max(0, fill));
}

/** Drives the green ring around the stop button. */
function paintMeter(rms: number): void {
  micSession.style.setProperty("--level", meterFill(rms).toFixed(3));
}

/** Map `view` (plus whether the desk is empty) onto the DOM. */
function paint(): void {
  const kind = view.kind;
  const screen = kind === "setup" ? "setup" : "session";
  document.body.dataset.screen = screen;
  document.body.dataset.view = kind;
  setupEl.hidden = screen !== "setup";
  sessionEl.hidden = screen !== "session";

  const overlay = overlayFor(view);
  overlayEl.hidden = overlay === null;
  sessionEl.dataset.overlay = overlay ? "on" : "off";
  if (overlay) {
    overlaySpinner.hidden = !overlay.spinner;
    overlayTitle.textContent = overlay.title;
    overlayDetail.hidden = overlay.detail === undefined;
    overlayDetail.textContent = overlay.detail ?? "";
  }
  overlayActions.hidden = kind !== "failed";

  const engineRunning = kind === "connecting" || kind === "live";
  micSession.hidden = !engineRunning;
  endedEl.hidden = kind !== "ended";
  if (kind !== "live") paintMeter(0);
  if (
    (screen === "setup" || barHidden) &&
    settingsPop.matches(":popover-open")
  ) {
    settingsPop.hidePopover();
  }

  deskEl.dataset.layout = layout;
  layoutBtn.setAttribute("aria-pressed", String(layout === "target"));
  layoutBtn.title =
    layout === "target" ? "Show both languages" : "Show the translation only";
  document.body.dataset.bar = barHidden ? "hidden" : "shown";
  barToggle.setAttribute("aria-pressed", String(barHidden));
  barToggle.title = barHidden ? "Show controls" : "Hide controls";

  micSetup.disabled = busy;
  micSession.disabled = busy || kind !== "live";
  retryBtn.disabled = busy;
  resumeBtn.disabled = busy;
  for (const btn of goBackButtons) btn.disabled = busy;
  deviceSetup.disabled = busy;
  deviceSession.disabled = busy;
  modelSetup.disabled = busy || engineRunning;
  modelSession.disabled = busy || engineRunning;
  modelSession.title = engineRunning ? "Stop the session to change engine" : "";
  const azureApplies = modelSetup.value === AZURE_ENGINE_ID;
  for (const select of [pauseSetup, pauseSession]) {
    select.value = pauseLength;
    select.disabled = busy || !azureApplies;
  }
  for (const select of [forceSealSetup, forceSealSession]) {
    select.value = forceSeal ? "on" : "off";
    select.disabled = busy || !azureApplies;
  }
  for (const field of azureFields) {
    field.title = azureApplies ? "" : "Azure only";
  }
  paintPhrases();
}

function setView(next: View): void {
  view = next;
  paint();
}

function paintPhrases(): void {
  const total = phrases.phrases.en.length + phrases.phrases.th.length;
  for (const btn of phrasesButtons) {
    btn.disabled = busy || !phrases.enabled;
    btn.title = phrases.enabled ? "" : "Not available in rehearsal";
    const count = btn.querySelector<HTMLElement>(".phrases-count");
    if (count) {
      count.hidden = total === 0;
      count.textContent = String(total);
    }
  }
  phrasesSave.disabled = busy;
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
  pinToBottom();
  // The "start speaking" overlay depends on whether the desk is empty.
  paint();
}

/** Keep the newest line in view. */
function pinToBottom(): void {
  paneEn.scrollTop = paneEn.scrollHeight;
  paneTh.scrollTop = paneTh.scrollHeight;
}

function clearDesk(): void {
  desk = { blocks: [], draft: null };
  paintDesk();
}

/** Drafts land only while a session is starting or live. */
function acceptsDrafts(): boolean {
  return view.kind === "connecting" || view.kind === "live";
}

/** `ended` still takes sealed lines: Gemini seals its last paragraph after the hub reports down. */
function acceptsBlocks(): boolean {
  return acceptsDrafts() || view.kind === "ended";
}

function applyEvent(raw: string): void {
  let event;
  try {
    event = decode(raw);
  } catch {
    return; // Skip a bad frame.
  }
  switch (event.kind) {
    case "status":
      // Hub stopped elsewhere (another tab, a restart): keep the transcript.
      // Our own Stop and the restarts we drive run while busy.
      if (event.phase === "down" && view.kind === "live" && !busy) {
        setView({ kind: "ended" });
      }
      return;
    case "level":
      if (view.kind === "live") paintMeter(event.level);
      return;
    case "draft":
      if (!acceptsDrafts()) return;
      desk = {
        ...desk,
        draft: event.text ? { en: event.text.en, th: event.text.th } : null,
      };
      paintDesk();
      return;
    case "block": {
      if (!acceptsBlocks()) return;
      const last = desk.blocks.at(-1)?.seq ?? 0;
      if (event.seq === last) return;
      const next: DeskBlock = {
        seq: event.seq,
        en: event.text.en,
        th: event.text.th,
      };
      desk =
        event.seq < last
          ? { blocks: [next], draft: null }
          : { blocks: [...desk.blocks, next], draft: null };
      paintDesk();
      return;
    }
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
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
}

function syncPair(
  from: HTMLSelectElement,
  to: HTMLSelectElement,
): void {
  to.value = from.value;
}

/** Reload selects and phrases. The view is ours, not the hub's. */
async function refresh(): Promise<ControlState> {
  const [state, devices, models, nextPhrases] = await Promise.all([
    api<ControlState>("/api/control"),
    api<DevicesPayload>("/api/audio/devices"),
    api<ModelsPayload>("/api/models"),
    api<PhrasesPayload>("/api/phrases"),
  ]);
  fillDevices(devices);
  fillModels(models);
  phrases = nextPhrases;
  paint();
  return state;
}

async function withBusy(action: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  paint();
  showError(null);
  try {
    await action();
  } catch (err) {
    showError(errorMessage(err));
  } finally {
    busy = false;
    paint();
    try {
      await refresh();
    } catch (err) {
      showError(errorMessage(err));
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

/** Copy what the pane shows, including the open paragraph. */
function copyPane(lang: "en" | "th"): void {
  const lines = desk.blocks.map((block) => block[lang]);
  if (desk.draft) lines.push(desk.draft[lang]);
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

/** setup | failed → connecting → live | failed. The session screen shows at once. */
/** `keepText` resumes after Stop: new captions continue below the kept transcript. */
function startSession(keepText = false): void {
  if (busy) return;
  if (!keepText) clearDesk();
  setView({ kind: "connecting" });
  void withBusy(async () => {
    try {
      // Sync Engine dropdown → server mode before Start (avoids blank fixture
      // when the UI shows Azure/Gemini but mode was still rehearsal).
      const engineId = modelSetup.value;
      if (engineId) {
        await api("/api/model", {
          method: "POST",
          body: JSON.stringify({ id: engineId }),
        });
      }
      // Fixed source from FOH direction: both engines translate one way.
      await api("/api/control/start", {
        method: "POST",
        body: JSON.stringify({ source: sourceFromOrder(), pauseLength, forceSeal }),
      });
      setView({ kind: "live" });
    } catch (err) {
      setView({ kind: "failed", message: errorMessage(err) });
    }
  });
}

/**
 * live → ended, transcript kept. Stays live (busy) until the hub stops, so a
 * final line the engine flushes on stop still lands on the desk.
 */
function stopSession(): void {
  if (view.kind !== "live") return;
  void withBusy(async () => {
    await api("/api/control/stop", { method: "POST" });
    setView({ kind: "ended" });
  });
}

/** ended | failed → setup, desk cleared. */
function goBack(): void {
  if (busy) return;
  clearDesk();
  setView({ kind: "setup" });
}

/** Direction changes restart a live engine; elsewhere they only reorder panes. */
function pushDirectionIfLive(): void {
  if (view.kind !== "live") return;
  void withBusy(async () => {
    clearDesk();
    await pushDirection();
  });
}

themeBtn.addEventListener("click", () => {
  setTheme(theme() === "dark" ? "light" : "dark");
});

layoutBtn.addEventListener("click", () => {
  setLayout(layout === "split" ? "target" : "split");
});

barToggle.addEventListener("click", () => {
  setBarHidden(!barHidden);
});

// Layout, bar, window, and full-screen changes resize the panes.
const paneResize = new ResizeObserver(pinToBottom);
paneResize.observe(paneEn);
paneResize.observe(paneTh);
void document.fonts.ready.then(pinToBottom);

micSetup.addEventListener("click", () => {
  if (view.kind === "setup") startSession();
});

micSession.addEventListener("click", stopSession);

// The desk is already empty unless this retry follows a Resume.
retryBtn.addEventListener("click", () => {
  if (view.kind === "failed") startSession(true);
});

resumeBtn.addEventListener("click", () => {
  if (view.kind === "ended") startSession(true);
});

for (const btn of goBackButtons) {
  btn.addEventListener("click", goBack);
}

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

/** A live Azure session restarts with the new pause length; otherwise Start sends it. */
function changePauseLength(select: HTMLSelectElement): void {
  const next: PauseLength = select.value === "short" ? "short" : "normal";
  setPauseLength(next);
  if (view.kind !== "live") return;
  void withBusy(async () => {
    await api("/api/pause-length", {
      method: "POST",
      body: JSON.stringify({ pauseLength: next }),
    });
  });
}

pauseSetup.addEventListener("change", () => changePauseLength(pauseSetup));
pauseSession.addEventListener("change", () => changePauseLength(pauseSession));

/** A live Azure session restarts with the new setting; otherwise Start sends it. */
function changeForceSeal(select: HTMLSelectElement): void {
  const next = select.value !== "off";
  setForceSeal(next);
  if (view.kind !== "live") return;
  void withBusy(async () => {
    await api("/api/force-seal", {
      method: "POST",
      body: JSON.stringify({ forceSeal: next }),
    });
  });
}

forceSealSetup.addEventListener("change", () => changeForceSeal(forceSealSetup));
forceSealSession.addEventListener("change", () => changeForceSeal(forceSealSession));

swapBtn.addEventListener("click", () => {
  order = order === "en-th" ? "th-en" : "en-th";
  paintOrder();
  pushDirectionIfLive();
});

langLeft.addEventListener("change", () => {
  syncLangPair("left");
  pushDirectionIfLive();
});
langRight.addEventListener("change", () => {
  syncLangPair("right");
  pushDirectionIfLive();
});

langPill.addEventListener("click", () => {
  order = order === "en-th" ? "th-en" : "en-th";
  paintOrder();
  pushDirectionIfLive();
});

for (const btn of phrasesButtons) {
  btn.addEventListener("click", () => {
    phrasesEn.value = phrases.phrases.en.join("\n");
    phrasesTh.value = phrases.phrases.th.join("\n");
    phrasesDialog.showModal();
  });
}

phrasesCancel.addEventListener("click", () => {
  phrasesDialog.close();
});

phrasesForm.addEventListener("submit", (event) => {
  event.preventDefault();
  // The hub trims, drops blank lines, and dedupes.
  const body = JSON.stringify({
    en: phrasesEn.value.split("\n"),
    th: phrasesTh.value.split("\n"),
  });
  void withBusy(async () => {
    const saved = await api<PhrasesPayload>("/api/phrases", {
      method: "PUT",
      body,
    });
    phrases = { phrases: saved.phrases, enabled: saved.enabled };
    phrasesDialog.close();
  });
});

for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  btn.addEventListener("click", () => {
    const lang = btn.dataset.copy;
    if (lang === "en" || lang === "th") copyPane(lang);
  });
}

paintThemeButton();
paintOrder();
paint();
connect();
// Page load: a hub that is already running opens straight into the live desk.
void refresh()
  .then((state) => {
    if (state.running && view.kind === "setup") {
      // Join the hub's direction so the target layout shows the translation.
      order = state.source === "th" ? "th-en" : "en-th";
      paintOrder();
      // A hub from before Pause length existed sends none.
      setPauseLength(state.pauseLength === "short" ? "short" : "normal");
      setForceSeal(state.forceSeal !== false);
      setView({ kind: "live" });
    }
  })
  .catch((err) => {
    showError(errorMessage(err));
  });

textSmaller.addEventListener("click", () => setTextScale(textScale - TEXT_SCALE.step));
textBigger.addEventListener("click", () => setTextScale(textScale + TEXT_SCALE.step));
textSizeValue.addEventListener("click", () => setTextScale(1));

themeSelect.addEventListener("change", () => {
  setTheme(themeSelect.value === "dark" ? "dark" : "light");
});

setTextScale(savedTextScale());
paintThemeButton();
