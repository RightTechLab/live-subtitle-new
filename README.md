# Stage boards (EN ↔ TH)

Fullscreen locked translation blocks for a conference stage. One language per screen. Not scrolling subtitles.

One Node process on the FOH machine owns the WebSocket hub and serves both boards.

```bash
npm install
npm start
```

Then open on two kiosk displays:

- http://127.0.0.1:8787/board?lang=en
- http://127.0.0.1:8787/board?lang=th

Both URLs show the same utterances. English shows English. Thai shows Thai. Text appears only when a block is committed. Nothing on screen is revised in place.

## Stack

| Piece | Role |
| --- | --- |
| `src/hub.ts` | Sole `seq` writer, HTTP static `/board`, WebSocket `/ws` |
| `src/shared/board-event.ts` | Shared `BoardEvent` types, encode/decode, monolingual `apply` |
| `src/fixture.ts` | Rehearsal reel of locked bilingual finals |
| `src/engines/*` | `TranslationEngine` adapters selected by `ENGINE` |
| `src/board/*` | Fullscreen board UI (esbuild → `dist/board`) |

Audio stays on the FOH machine later. Kiosks never open a microphone. The WebSocket carries text only.

## Engine

| `ENGINE` | What boots |
| --- | --- |
| unset | Fixture reel. No API key. REHEARSAL chrome on the boards. |
| `gemini` | Gemini Live Translate adapter. Stub: process exits before listen. |
| `azure` | Azure Speech Translation adapter. Stub: process exits before listen. |

```bash
ENGINE=azure npm start
ENGINE=gemini npm start
```

Do not put keys in the environment until someone has read `src/engines/gemini.ts` and `src/engines/azure.ts` and replaced the stub. Copy `.env.example` only after that review.

| Engine | Variables read inside that adapter |
| --- | --- |
| azure | `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` |
| gemini | `GEMINI_API_KEY` |

`HOST` defaults to `127.0.0.1`. `PORT` defaults to `8787`. At the venue, set `HOST` to the wired FOH interface. Do not bind venue Wi-Fi.

## What this repo will not do

One engine per process. No shadow comparison, no clap test, no glossary, no subtitle ticker, no second hub.
