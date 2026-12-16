# J.A.R.V.I.S — Gemini Live desktop agent

A voice-first AI agent for **Windows and macOS** with a small, plain control bar, in the spirit of JARVIS and FRIDAY. You talk to it, and it answers in real time through **Gemini Live**. It has **80+ tools**:

- Finishes multi-step tasks on its own, with a live checklist on the HUD.
- Drives its own browser: fills forms, clicks, scrolls, navigates.
- Manages files, windows, layouts and popups.
- Reports devices, Wi-Fi signal and battery, and controls power.
- Sees through the camera and remembers faces and voices.
- Wakes when you say its name, offline.
- Connects to outside services through MCP connectors.
- Remembers the conversation across restarts.

## Stack (and why)

| Layer | Choice | Why |
|---|---|---|
| Runtime | **Electron 44 + TypeScript (Node 22)** | One runtime gives a transparent, always-on-top, click-through overlay plus full OS access. No Python. |
| AI | **Gemini Live** via `@google/genai` (`gemini-3.8-live`) | Native audio-to-audio over WebSocket, with built-in VAD, barge-in, transcription, tool calling and Google Search. |
| Native control | **koffi** FFI: `user32.dll` on Windows, CoreGraphics on macOS | Calls the OS directly in microseconds, with no `node-gyp` build step. On macOS, windows, UI elements and browser tabs go through System Events and AppleScript. |
| UI | Vanilla TS + Canvas, no framework | Small bundle and no virtual-DOM overhead. The idle screen costs almost no processor time. |
| Build | esbuild | Full build in under 1 s. |

## Install (Windows)

Run `JARVIS-Setup-<version>.exe` from `release/`. Pick a folder, and you get Start-menu and desktop shortcuts plus an uninstaller.

- **Data:** your settings, memories and people stay in `%APPDATA%\jarvis-live`, and the uninstaller keeps them.
- **Large downloads:** the voice and wake models (~450 MB) download on first use into `%APPDATA%\jarvis-live\cache`. Set `JARVIS_DATA_DIR` to put them on another drive.

To build the installer yourself:

```bash
npm run dist
```

## Install (macOS)

**From source (easiest):** double-click **`Run.command`** in Finder. On the first run it installs the dependencies (needs [Node.js 22+](https://nodejs.org)), then builds and launches JARVIS. JARVIS lives in the menu bar (reactor icon), not the Dock.

- If macOS won't open the file, right-click it → **Open**, or run `chmod +x Run.command` once.
- **Installer:** `JARVIS-<version>-arm64.dmg` (Apple Silicon) or `JARVIS-<version>-x64.dmg` (Intel). GitHub Actions builds them, or run `npm run dist:mac` on a Mac. They are ad-hoc signed, not notarized, so on first launch right-click the app → **Open**, or run `xattr -cr /Applications/JARVIS.app`.

macOS asks for these permissions in System Settings → Privacy & Security. JARVIS shows a notice for any that are missing:

| Permission | Needed for |
|---|---|
| **Accessibility** | Mouse, keyboard, window control, reading UI elements |
| **Screen Recording** | Seeing the screen (vision, `look_at_screen`) |
| **Microphone** / **Camera** | Talking to it / it seeing you |
| **Automation** (asked per app) | Browser tabs, System Events, Music/Spotify, restart/shut down |

After granting Accessibility or Screen Recording, quit and relaunch JARVIS. When it runs from source, the permissions are granted to `Electron`.

## Run from source

```bash
npm install
```

```bash
npm start
```

On first launch the HUD asks for your Gemini API key (get one at <https://aistudio.google.com/apikey>). The key is stored only in your local app-data folder. You can also put it in `.env` (copy `.env.example`).

```bash
npm run selftest
```

`selftest` checks the native tools on this machine, renders every HUD widget, saves a snapshot and exits.

### Controls

| Action | Default hotkey (fallback if taken) |
|---|---|
| Talk (toggle mic) | `Ctrl+Alt+Space` → `Ctrl+Shift+Space` → `Alt+Shift+J`, or click the dot |
| Show/hide HUD | `Ctrl+Alt+J` → `Alt+Shift+H` |
| Stream screen (vision) | `Ctrl+Alt+V` → `Alt+Shift+V` |

Hover a button to see which combination is active. The HUD is click-through everywhere except on its own widgets. Drag panels by the header, resize them from the corner, and collapse or close them from the header buttons. The tray icon has the same controls.

Example prompts:
- "Show me my system telemetry."
- "Open Spotify and play the next track."
- "Put Chrome on the left half and VS Code on the right."
- "What's on my screen? Click the Sign in button."
- "Chart Bitcoin's price over the last week."
- "Build me an interactive 3D solar system."
- "Set a 10-minute timer for tea."
- "Remember that my project is called Atlas."

## Architecture

```
┌──────────────── Renderer (HUD) ─────────────────┐        ┌──────────── Main process ───────────┐
│ Mic 16kHz ─AudioWorklet─► LiveClient ◄─WSS─► Gemini Live                                      │
│ Player 24kHz ◄──────────┘   │ toolCall                                                         │
│                             ▼                                                                  │
│                        Dispatcher ── location:'renderer' ─► UI tools (panels, charts, fx)     │
│        validate → confirm? → run → log → respond  │                                           │
│                             └── location:'main' ─IPC─► registry.execute() ─► OS tools (koffi) │
└──────────────────────────────────────────────────┘        └─────────────────────────────────────┘
```

- **One tool contract.** Every tool is `{ name, description, parameters (JSON Schema), confirm?, timeoutMs?, run }`. The schema is converted to Gemini's format at connect time and also used to **validate and coerce** arguments before execution (for example `"42"` becomes `42`, and enum casing is fixed).
- **One pipeline.** Lookup → validate → user approval for dangerous tools → execute with timeout → log in the HUD → compact the result (≤12k chars) → `sendToolResponse`. All calls in a batch run **in parallel**.
- **Vision.** Precise screenshots (`look_at_screen`, `scan_ui`, `locate_on_screen`) use fast GDI capture. Windows can't exclude a transparent Electron overlay from capture, so the HUD steps off-screen only for the instant of the screen copy (~50 ms, measured). That way the AI sees your real desktop. The continuous VISION stream never hides the HUD, so there's no flicker.
- **Precise clicking, in three tiers.**
  1. `scan_ui` reads every control through native Windows UI Automation (COM, compiled once in a persistent host) and sends a numbered screenshot. `click_element` / `set_element_text` then act by number, pixel-exact.
  2. `locate_on_screen` asks `gemini-3.8-flash` to find the target's bounding box on a full-resolution screenshot. Use it for web pages and custom UIs.
  3. Raw coordinates are the last resort.
  During every AI mouse action, the HUD is fully click-through, so its panels can't swallow clicks.
- **Senses.** Webcam vision, face recognition (face-api on WebGL, 128-d descriptors), and speaker recognition (3D-Speaker CAM++, 28 MB, about 0.1 s per sentence, plus a man/woman hint). All of it runs on this PC. Face and voice data are encrypted with Windows data protection.
- **Coordinates.** Everything uses Gemini's native **0–1000 normalized grid**. It is converted to physical pixels with DPI scaling, so clicks land correctly at any resolution.
- **Long sessions.** Session-resumption handles, context-window compression and `goAway` handling hop to new connections seamlessly. Reconnects use exponential backoff, and auth/config errors stop the retries.
- **Latency.** Mic chunks are 32 ms, the VAD is tuned aggressively (450 ms silence), playback uses a 30 ms jitter buffer, and barge-in flushes audio instantly. The `RESPONSE` value under ⋯ on the bar shows measured voice-to-voice latency.

### Tools

**OS (main process):** `open_app` (Start-menu index, Store apps included), `open_url`, `list_windows`, `window_control` (focus/min/max/restore/close/move), `close_app`, `mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`, `type_text` (Unicode), `press_keys`, `media_control`, `look_at_screen`, `get_system_info`, `get_datetime`, `clipboard_read/write`, `run_command`⚠, `list_directory`, `read_file`, `write_file`⚠, `search_files`, `reveal_in_explorer`, `web_fetch`, `set_timer`, `list_timers`, `cancel_timer`, `remember`, `recall`, `forget`.
**HUD (renderer):** `show_panel`, `show_chart`, `show_stats`, `show_visual` (sandboxed HTML/JS), `show_system_monitor`, `update_panel`, `move_panel`, `close_panel`, `list_panels`, `notify`, `mark_screen`, `point_at`, `hud_control`.
**Context & browser:** `get_desktop_context` (every app with window counts, browser windows with tabs and URLs, taskbar, top processes, CPU/RAM), `browser_control` (list/switch/close/new tab, navigate, back/forward/reload, new/close window), `list_processes`.
**Precision UI:** `scan_ui`, `click_element`, `set_element_text`, `locate_on_screen`, `wait`.
**Senses:** `camera_control`, `identify_people`, `enroll_face`, `enroll_voice`, `who_is_speaking`, `list_people`, `forget_person`⚠.
**Built in:** Google Search.

⚠ = requires approval in the HUD Locking the screen and a short list of read-only commands never ask. (Set `AUTO_APPROVE=true` to skip, which is not recommended).

### Adding a tool

Add an entry to any array in `src/main/tools/*.ts`, or to `src/renderer/tools/ui-tools.ts` for HUD tools:

```ts
{
  name: 'lock_pc',
  description: 'Lock the Windows session.',
  parameters: obj({}),
  confirm: true,
  run: () => chord('win+l'),
}
```

The tool is registered, validated, logged and exposed to Gemini automatically.

## Requirements and storage

- **Small local models:** downloaded once into `.cache` next to the app (not your C: profile): natural voices about 60 MB each, voice recognition 28 MB, memory search 118 MB.
- **Data:** your settings, memories and the face/voice database live in `%APPDATA%\jarvis-live` (Windows) or `~/Library/Application Support/jarvis-live` (macOS). JARVIS needs some free disk space to save them.

## Security

- The renderer is sandboxed (`contextIsolation`, no Node) and only talks to the main process through a typed preload bridge.
- AI-generated visuals run in a separate `visual://` origin with `sandbox="allow-scripts"`. They can't reach the HUD, IPC or your files.
- Shell commands and file writes need your click to approve, and the request auto-denies after 60 s.
- The AI's file tools can't read or write JARVIS's own data folder or `.env` files (API key, biometrics). This blocks prompt-injection attempts to steal them.
- If Gemini rejects the session (no credits, invalid key, quota), JARVIS stops retrying and tells you exactly what to fix.

## Limits

- Windows and macOS are supported; Linux is not. On macOS, reading and pressing UI elements depends on each app's Accessibility support, so it is less complete than Windows UI Automation.
- CI builds and smoke-tests the Mac version on a GitHub macOS runner. That runner can't grant Accessibility or Screen Recording, so mouse, vision and window control on a Mac are only exercised on a real machine.
- Only the primary monitor is supported for clicks and vision.
- The model ID comes from Google's current Live docs. To change it, set `GEMINI_MODEL` in `.env`.

## Offline mode (no API key, no setup)

Install [Ollama](https://ollama.com) and download a model that can hear, see and use tools: `ollama pull gemma4:e2b`.
JARVIS finds it, starts Ollama if needed and picks the best model by itself.

- **Automatic** (default): Gemini Live when there is a key and internet, otherwise the local model. It switches by itself if Gemini drops out, and back again later.
- **Gemini only** / **Offline only**: choose in Settings → AI engine.
- Everyday commands ("open chrome", "volume up", "chrome kholo", "timer 5 minutes") run instantly without any model.

### What makes it quick

- **Several steps at once.** Plain requests such as "open Notepad and type hello" run without the AI model. For others the model plans all the sure steps together.
- **A head start.** In "open Chrome and ...", Chrome opens while you are still talking. Only programs and websites start early.
- **Buttons are known in advance.** The list of buttons on screen is refreshed as you speak and after each action.
- **Learned tasks.** A task that worked is repeated without the model when you ask for it again. See them in Settings → Memory. Say "no, that's wrong" to drop the last one.
- **Pauses don't cut you off.** If the last word shows that the sentence isn't finished ("and", "اور"), it waits about 1.5 seconds.

## Memory and knowledge

- Say "remember that my car is a red Corolla", "my wife's name is Sara", "from now on answer in Urdu". Ask about it any time, in English or Urdu, in other words than you used. New facts replace old ones.
- "Learn C:\\docs\\prices.pdf", or Settings → Memory, teaches it PDF, Word and text files.
- "What do you know about me?", "forget about my car", "forget everything".
- Only the few notes that fit a question are given to the model, so answers stay fast. Passwords, PINs and card numbers are refused. Everything is in `memory.json` in the app-data folder, on this PC. When Gemini is used, notes that help the answer are sent to it.

## Changing its settings

Click the gear for the full-screen settings, or just ask: "go offline", "use the fast model", "talk slower", "call me boss", "use a female voice", "give me detailed answers", "download the model qwen3:4b". Anything that makes it less private or less careful asks for a click first.

## Voices

- **Speaking:** natural English and Urdu voices, male and female, run inside JARVIS without internet. Urdu and Roman Urdu are answered in Urdu.
- **Listening:** English commands are heard by Vosk, spoken Urdu by AI4Bharat's IndicConformer (made for Urdu, 460 MB), and unclear English by Whisper (about 510 MB); all downloaded once, all without internet.
- **Who is talking:** say "remember my voice" and talk for ten seconds; after that it knows you. It is a convenience, not a lock: a recording can fool it.

Credits: [IndicConformer](https://huggingface.co/ai4bharat/indicconformer_stt_ur_hybrid_ctc_rnnt_large) Urdu speech recognition by AI4Bharat (MIT). [Piper](https://github.com/OHF-Voice/piper1-gpl) voices *northern_english_male* (OpenSLR 83, CC BY-SA 4.0), *jenny_dioco* (Jenny by Dioco), *fasih* and *aegis_female* (MIT), run by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache 2.0) with eSpeak NG pronunciation (GPL-3.0).

## You stay in control

- Move the mouse while JARVIS is using it and it lets go at once. Press **Esc twice** or **STOP** to end the task.
- Clicks that send, post or delete wait 3 seconds so you can cancel. Payments always need your approval.
- Cursor speed and the pause are in Settings.

`npm run offlinetest` checks all of this on your PC (it moves the mouse for about two minutes).
