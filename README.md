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

The process boots idle (`phase=down`). Press **Start** on the FOH desk to run the fixture reel or the live engine. Boards stay fullscreen with no controls.

Both board URLs show the same utterances. English shows English. Thai shows Thai. Text appears only when a block is committed. Nothing on screen is revised in place.

## Stack

| Piece | Role |
| --- | --- |
| `src/hub.ts` | Sole `seq` writer, HTTP static, WebSocket `/ws` |
| `src/control.ts` | FOH Start/Stop + audio-device API |
| `src/shared/board-event.ts` | Shared `BoardEvent` types, encode/decode, monolingual `apply` |
| `src/fixture.ts` | Rehearsal reel of locked bilingual finals |
| `src/engines/*` | `TranslationEngine` adapters selected by `ENGINE` |
| `src/board/*` | Fullscreen board UI (esbuild → `dist/board`) |
| `src/foh/*` | FOH split EN|TH desk + controls (esbuild → `dist/foh`) |

Audio capture stays on the FOH machine. Kiosks never open a microphone. The WebSocket carries text only.

## Engine

| `ENGINE` | What Start runs |
| --- | --- |
| unset | Fixture reel. No API key. REHEARSAL chrome on the boards. |
| `gemini` | Gemini Live Translate (dual EN↔TH Live sessions + mic PCM). |
| `azure` | Azure Speech Translation adapter (still a stub). |

```bash
ENGINE=gemini npm start
ENGINE=azure npm start
```

| Engine | Variables read inside that adapter |
| --- | --- |
| azure | `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` |
| gemini | `GEMINI_API_KEY`, optional `GEMINI_MODEL` / `GEMINI_MODELS` |

Gemini Live Translate opens two sessions (`target=th` and `target=en`) so either spoken language can fill both boards. The model streams short transcript fragments continuously (not turn-based); the adapter seals a locked bilingual board block on a pause, sentence end, or ~2s of speech. Audio is 16 kHz mono PCM from `readPcm()`: default `AUDIO_SOURCE=mic` via ffmpeg avfoundation. Pick the device on the FOH desk (`AUDIO_DEVICE`), or set it in `.env`. Set `GEMINI_DEBUG=1` to log raw fragments.

`HOST` defaults to `127.0.0.1`. `PORT` defaults to `8787`. At the venue, set `HOST` to the wired FOH interface. Do not bind venue Wi-Fi.

## What this repo will not do

One engine per process. No shadow comparison, no clap test, no glossary, no subtitle ticker, no second hub.
