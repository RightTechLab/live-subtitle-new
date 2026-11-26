# Run the hub on Windows

This guide sets up the live-translation hub on a Windows laptop for the FOH desk. The hub records the mic with ffmpeg and sends captions to the EN and TH boards.

## 1. Install the tools

Open PowerShell and run:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
winget install Git.Git
```

Close PowerShell and open a new one so it finds the new programs. Then check:

```powershell
node -v          # v20 or newer
ffmpeg -version  # prints a version
git --version
```

If `winget` is missing, install each tool by hand:

- Node: nodejs.org → **Windows Installer (.msi)**, LTS.
- ffmpeg: ffmpeg.org → Windows builds from **gyan.dev** → `ffmpeg-release-essentials.zip`. Extract it to `C:\ffmpeg`, then add `C:\ffmpeg\bin` to your user **Path** (Start → "environment variables" → Environment Variables… → Path → Edit → New).
- Git: git-scm.com.

## 2. Allow mic access

Windows Settings → Privacy & security → Microphone. Turn on **Let desktop apps access your microphone**.

## 3. Get the code

```powershell
git clone https://github.com/Phoovich/live-translation.git
cd live-translation
```

If the folder already exists, run `cd live-translation`, then `git pull`.

## 4. Add `.env`

Copy `.env` from the Mac into the `live-translation` folder. It holds the Azure and Gemini keys and is not in git. Send it privately, never in a group chat.

If the stage boards run on other machines, set this line in `.env`:

```
HOST=0.0.0.0
```

## 5. Load Names & terms

Pick the list for your stage and day:

```powershell
copy docs\btc2026-terms\main-day1.json phrases.json
```

Lists: `main`, `citadel`, `workshop` × `day1`, `day2`. To change the list while the hub runs, use ⚙ → **Names & terms** in FOH instead.

## 6. Start the hub

```powershell
npm install
npm start
```

`npm start` checks types, builds the pages, and starts the hub. It is ready when the board URLs print.

If you see "running scripts is disabled on this system", run this once and try again:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

## 7. Test before the session

1. Open `http://127.0.0.1:8787/`.
2. In the audio device list, select the mic **by name**. The numbers change when USB devices are plugged in or removed.
3. Select the engine (Azure) and the direction.
4. Select **Start** and say one sentence. A grey draft appears on the desk, then a finished line.
5. Open `http://127.0.0.1:8787/board?lang=th` and check that the caption appears.

## 8. Show the boards on other screens

Do this only if you set `HOST=0.0.0.0`.

1. When Windows Firewall asks, select **Allow** for private networks.
2. Run `ipconfig` and note the laptop's IPv4 address.
3. On each board screen, open `http://<laptop-ip>:8787/board?lang=en` or `?lang=th`.

## Every morning

1. `git pull`, then `npm start`.
2. Load that day's Names & terms list.
3. Select the mic by name.
4. Start, say one sentence, and check the desk and the boards.

## Limits

- **One Azure session at a time.** The free F0 tier allows one session per key. A second stage on the same key fails with error `4429`. Put other stages on Gemini.
- **Free hours run out.** F0 includes 5 audio hours per month. Check usage in the Azure portal before the event.
- **Fallback.** If Azure fails, switch **Engine** to Gemini in FOH.
- **After the event,** rotate the Azure and Gemini keys, because `.env` was shared.

## If something fails

| Symptom | Fix |
| --- | --- |
| `ffmpeg failed to list devices ... ENOENT` | ffmpeg is not on PATH. Reinstall it, then open a new PowerShell. |
| `no dshow audio device N (found: ...)` | Select a mic from the list in FOH. The error lists the devices it found. |
| Start works but no captions | Check Windows mic privacy (step 2) and that the right mic is selected. |
| Azure error `4429` | Another session uses the same key. Stop it, or switch to Gemini. |
| Boards on other machines do not load | Set `HOST=0.0.0.0`, allow the firewall prompt, and use the laptop's IP. |

To report a problem, send the error from the PowerShell window running the hub and the output of:

```powershell
ffmpeg -hide_banner -list_devices true -f dshow -i dummy
```
