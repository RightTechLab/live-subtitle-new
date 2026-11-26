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

## Stage setup

Each stage has one laptop and one LED display. The desk is also the audience view, so the stage needs no board URL.

1. Connect the LED to the laptop as an extended display, not a mirrored one.
2. Run `npm start` on the laptop.
3. Open the desk at http://127.0.0.1:8787/ on the LED and make the window full-screen.
4. Click the layout button next to the gear. The desk shows only the translation: Thai in an English→Thai session, English in a Thai→English session.
5. Click the round arrows button above the bar to hide the bar. Click it again to bring the bar back.

The translation-only layout sizes text by screen height, so LED displays 1152 px tall work at any width from 896 px to 1920 px. The desk remembers the layout after a refresh. The bar always comes back after a refresh.

Three stages with Azure need an S0 Speech resource. The F0 tier allows one concurrent session, so a second stage fails with websocket error `4429`.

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
| `gemini` | Gemini Live Translate (one Live session, fixed source from FOH direction → other language; live drafts). |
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

Gemini Live Translate opens one session in the FOH direction (English→Thai or Thai→English), the same as Azure. The input transcript is the source text and the output transcript is the target text. `echoTargetLanguage` is off, so the model stays silent on speech it hears as the target language, and the adapter drops those input pieces too, so Thai script never lands under English (or the reverse). The model has no source-language setting: `inputAudioTranscription.languageCodes` did not stop Thai-accented English from being heard as Thai in `scripts/bench-gemini.mts`, so the adapter does not send it. That speech is lost from both panes. Swapping direction while live restarts the session. The model streams short transcript fragments continuously (not turn-based); the adapter grows a live draft on the desk and locks a bilingual paragraph after a pause (or a long force ceiling). Audio is 16 kHz mono PCM from `readPcm()`: default `AUDIO_SOURCE=mic` via ffmpeg (avfoundation on macOS, dshow on Windows). Pick the device on the FOH desk (`AUDIO_DEVICE`), or set it in `.env`. Set `GEMINI_DEBUG=1` to log raw fragments.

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

**Phrase list:** on the FOH desk, open **Names & terms** and enter the event's speaker names, sponsors, and jargon, one per line, in the English and Thai boxes. The live engine uses the list for the language being spoken: Azure as a `PhraseListGrammar`, Gemini as `customVocabulary`. The hub saves both lists to `phrases.json` in its working directory, so they survive a page refresh and a hub restart. Saving during a live session restarts the engine. The editor is disabled only in rehearsal. On a synthetic Azure test of names, source word errors fell from 15% to 0%. It fixes the spoken-language text. The translated side still depends on the engine's translator.

**Reconnect:** if the Azure session is canceled mid-event (network drop past the SDK's own retries), the engine reopens it with backoff and replays the audio not yet sealed into a block, so captions resume about 1 s late instead of stopping or skipping words.

**Pause length:** the FOH **Pause length** setting (setup screen and ⚙) picks how long a pause seals a block. **Normal** keeps the SDK default. **Short (faster captions)** sets `Speech_SegmentationSilenceTimeoutMs` to 300 ms. Changing it during a live Azure session restarts the engine. Gemini has its own sealing, so the setting is disabled there.

**Long blocks:** once Azure has kept a block open for 8 s of speech, the engine looks for a pause of 80 ms and ends the audio stream there, so Azure seals the block with its own translation. At 12 s with no pause, it cuts at the quietest 60 ms of the next second. A new session takes the audio after the cut, so blocks stay under about 13 s. A cut outside a real pause can clip one word at the seam (3 of 20 seams in testing, 2 of them at the 12 s fallback). The FOH **Split long sentences** setting (setup screen and ⚙, default **On**) turns these cuts off for speakers they hurt; Azure then seals only at its own pause. Changing it during a live Azure session restarts the engine.

**Thai "3ารถ":** Azure th-TH writes สามารถ as 3ารถ, also inside ความสามารถ. The engine rewrites it before publishing. When Thai is the source, the English translation was made from the wrong text and can still say "3 cars".

**Free vs paid:** F0 gives 5 audio hours of speech translation per month and 1 concurrent session. A multi-day event needs Standard **S0**.

**Tuning:** `scripts/bench-azure-suite.sh <dataDir> <runTag> <config> [phrases.json]` replays each clip in `<dataDir>/clips.tsv` (16 kHz PCM) in real time through `scripts/bench-azure.mts`, which books audio seconds in a ledger, refuses past a budget or while the hub is running, and writes every draft and final event. `scripts/score-azure.mts` scores those events against caption references for latency, draft flicker, block size, term hits, and error rate per config. `scripts/yt-captions.mts` and `scripts/mine-terms.mts` build references and phrase-list candidates from YouTube auto-captions. On 2024 Bitcoin Thailand talks (3 Thai and 2 English 2-minute clips), the default segmentation kept blocks open 14-30 s on fast speakers. `Speech_SegmentationSilenceTimeoutMs=300` cut the median time from first word to sealed block from 6.7 s to 3.1 s (Thai) and from 16.1 s to 7.4 s (English). Source error rose from 0.081 to 0.085 (Thai) and from 0.042 to 0.050 (English). That is the **Short** pause length. Run-on speakers still made 25-30 s blocks at 300 ms, which the force-seal above caps. `Speech_SegmentationMaximumTimeMs` cannot do that: its minimum is 20 s. Semantic segmentation split Thai mid-word.

Azure has two result streams (Maestra-like):

| Azure event | Desk | Boards |
| --- | --- | --- |
| `recognizing` (interim) | **Draft** — muted open paragraph; text/translation can revise | ignored |
| `recognized` (final) | **Committed** block — locked blue-rail line; draft cleared | locked card |

`HOST` defaults to `127.0.0.1`. `PORT` defaults to `8787`. At the venue, set `HOST` to the wired FOH interface. Do not bind venue Wi-Fi.

## What this repo will not do

One engine per process. No shadow comparison, no clap test, no glossary, no subtitle ticker, no second hub.
