# Stage boards (EN ↔ TH)

Fullscreen locked translation blocks for a conference stage. One language per screen. Not scrolling subtitles.

One Node process on the FOH machine owns the WebSocket hub, the FOH desk, and both boards.

```bash
npm install
npm start
```

Open the FOH desk, then the kiosks:

- http://127.0.0.1:8787/ — FOH desk (split EN|TH live panes + bottom bar)
- http://127.0.0.1:8787/board?lang=en
- http://127.0.0.1:8787/board?lang=th

The process boots idle (`phase=down`). Press **Start** on the FOH desk to run the live engine (`ENGINE=gemini` / `azure`). With `ENGINE` unset, Start is a blank rehearsal (no demo captions). Boards stay fullscreen with no controls.

Both board URLs show the same utterances. English shows English. Thai shows Thai. Text appears only when a block is committed. Nothing on screen is revised in place.

## Stack

| Piece | Role |
| --- | --- |
| `src/hub.ts` | Sole `seq` writer, HTTP static, WebSocket `/ws` |
| `src/control.ts` | FOH Start/Stop + audio-device API |
| `src/shared/board-event.ts` | Shared `BoardEvent` types, encode/decode, monolingual `apply` |
| `src/fixture.ts` | Blank rehearsal when `ENGINE` is unset |
| `src/engines/*` | `TranslationEngine` adapters selected by `ENGINE` |
| `src/board/*` | Fullscreen board UI (esbuild → `dist/board`) |
| `src/foh/*` | FOH split EN|TH desk + controls (esbuild → `dist/foh`) |

Audio capture stays on the FOH machine. Kiosks never open a microphone. The WebSocket carries text only.

## Engine

| `ENGINE` | What Start runs |
| --- | --- |
| unset | Blank rehearsal (no demo captions). No API key. |
| `gemini` | Gemini Live Translate (dual EN↔TH Live sessions + mic PCM). |
| `azure` | Azure Speech Translation (fixed source from FOH direction → other language; interim drafts). |

```bash
ENGINE=gemini npm start
ENGINE=azure npm start
```

`ENGINE` is the boot default. On the FOH desk, the **Engine** dropdown switches between **Azure Speech Translation** and **Gemini Live Translate** at runtime (Stop/Start if a session is live).

| Engine | Variables read inside that adapter |
| --- | --- |
| azure | `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` |
| gemini | `GEMINI_API_KEY`, optional `GEMINI_MODEL` / `GEMINI_MODELS` |

Gemini Live Translate opens two sessions (`target=th` and `target=en`) so either spoken language can fill both boards. The model streams short transcript fragments continuously (not turn-based); the adapter grows a live draft on the desk and locks a bilingual paragraph after a pause (or a long force ceiling). Audio is 16 kHz mono PCM from `readPcm()`: default `AUDIO_SOURCE=mic` via ffmpeg avfoundation. Pick the device on the FOH desk (`AUDIO_DEVICE`), or set it in `.env`. Set `GEMINI_DEBUG=1` to log raw fragments.

### Azure Speech Translation (chosen path)

Docs: [Speech translation overview](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-translation).

This repo uses **standard real-time speech translation** (streaming audio → transcript + translated text). That is **not**:

| Azure product | Role here |
| --- | --- |
| **Speech Translation** (Speech resource) | **Used** — mic PCM → bilingual board text |
| Azure Translator (text REST) | Not used alone — needs separate STT first |
| Live Interpreter / speech-to-speech | Not used — boards need text, not spoken audio |
| `gpt-realtime-translate` (Foundry realtime) | Not used — different API; optional later |

**Provision:** Azure Portal → create a **Speech** resource (pay-as-you-go; Free F0 or Standard S0) → **Keys and Endpoint** → set `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION` (e.g. `southeastasia`). A Translator-only resource key will not drive `TranslationRecognizer`.

**Runtime:** one continuous `TranslationRecognizer` with **fixed** source from the FOH direction (English→Thai / Thai→English). Multilingual auto-detect is not used — Azure does not emit interim translations in that mode. Fits Free **F0** (1 concurrent session).

Azure has two result streams (Maestra-like):

| Azure event | Desk | Boards |
| --- | --- | --- |
| `recognizing` (interim) | **Draft** — muted open paragraph; text/translation can revise | ignored |
| `recognized` (final) | **Committed** block — locked blue-rail line; draft cleared | locked card |

`HOST` defaults to `127.0.0.1`. `PORT` defaults to `8787`. At the venue, set `HOST` to the wired FOH interface. Do not bind venue Wi-Fi.

## What this repo will not do

One engine per process. No shadow comparison, no clap test, no glossary, no subtitle ticker, no second hub.
