import { app, BrowserWindow, desktopCapturer, dialog, shell, clipboard, globalShortcut, ipcMain, Menu, nativeImage, protocol, screen, session, systemPreferences, Tray } from 'electron';
import { settingsPane } from './native/mac';
import { cursorPos, escapeDown, isWindows, setPace, w32 } from './native/win32';
import { guard } from './guard';
import { abortChat, detectLocal, isOnline, localChat } from './local-model';
import { difference, snapshot } from './settle';
import { smartTools } from './tools/smart';
import { agentSettingsTools } from './tools/agent-settings';
import { forget, importOldMemories, learnFile, learnText, listMemory, relevant, remember, setMemoryListener, warmMemory } from './memory-store';
import path from 'node:path';
import type { AppConfig, HotkeyAction } from '../shared/types';
import { getConfig, setConfig } from './config';
import { sampleStats } from './stats';
import { fileTools } from './tools/files';
import { inputTools } from './tools/input';
import { memoryTools } from './tools/memory';
import { execute, manifest, obj, register, type ToolContext } from './tools/registry';
import { captureFrame, screenTools } from './tools/screen';
import { systemTools } from './tools/system';
import { uiTools } from './tools/ui';
import { contextTools } from './tools/context';
import { webAgentTools } from './tools/web-agent';
import { deviceTools, startDeviceWatch } from './tools/devices';
import { fileOpsTools } from './tools/file-ops';
import { dataDir } from './paths';
import { connectMcp, disconnectMcp, mcpFile, mcpStatus } from './mcp';
import { closeBrowser } from './browser';
import { desktopSummary, recentActivity, startDesktopWatch } from './desktop-watch';
import { addTurn, recentTurns } from './history';
import { readAhead, screenMap } from './on-screen';
import { onScreen } from './tools/smart';
import { installCrashLogging, log, logDir, readLogs } from './logger';
import { uia } from './native/uia';
import { readScreen } from './native/ocr';
import { listModels, setCaptureGuard, setOffline } from './vision';
import fs from 'node:fs';
import { addFaces, addVoice, faceDb, forgetPerson, listPeople, matchVoice } from './people';
import { hear, prepareEars } from './listen';
import { prepareVoice, speak } from './voice';
import { embedVoice, loadVoiceModel, voiceSex } from './voiceprint';
import { matchApp, warmAppIndex, windowTools } from './tools/windows';
import { webTools } from './tools/web';
import { notificationTools, startNotificationWatch } from './notifications';
import { drawTools } from './tools/draw';
import { screenNow, watchScreen } from './screen-watch';
import { keepAlive, quitOnPurpose, startWithWindows } from './keepalive';

// Sandboxed origin for AI-generated interactive visuals (HTML/JS panels). Isolated from the HUD.
protocol.registerSchemesAsPrivileged([
  { scheme: 'visual', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Isolated origin for the offline wake-word engine (its WebAssembly glue needs eval; the HUD must not).
  { scheme: 'wakehost', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Local ML model files for the HUD (face recognition), served read-only from node_modules.
  { scheme: 'models', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
const visuals = new Map<string, string>();

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// A transparent always-on-top overlay must never be treated as "covered": Chromium's occlusion
// tracking would pause its rendering and animations (frozen HUD, stuck fade-ins, unclickable bar).
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-background-timer-throttling');

if (!app.requestSingleInstanceLock()) app.quit();
installCrashLogging();

register([
  {
    name: 'read_logs',
    description: "Read JARVIS's own error log (failed tools with their arguments, connection errors, crashes) to diagnose problems.",
    parameters: obj({ level: { type: 'string', enum: ['error', 'warn', 'all'], default: 'error' }, limit: { type: 'integer', default: 30, maximum: 200 }, date: { type: 'string', description: 'YYYY-MM-DD (default: last 3 days)' } }),
    run: ({ level, limit, date }) => readLogs({ level, limit, date }),
  },
  ...agentSettingsTools, ...smartTools, ...fileOpsTools, ...deviceTools, ...webAgentTools, ...contextTools, ...uiTools, ...inputTools, ...windowTools, ...screenTools, ...systemTools, ...fileTools, ...webTools, ...notificationTools, ...drawTools, ...memoryTools]);

let win: BrowserWindow | null = null;
let mcpReady: Promise<unknown> = Promise.resolve();
let tray: Tray | null = null;

let askId = 0;
const asks = new Map<number, (ok: boolean) => void>();

const ctx: ToolContext = {
  win: () => win,
  emit: (channel, payload) => win?.webContents.send(channel, payload),
  async passthrough(fn) {
    hit.agent++;
    setCapture(false);
    try {
      return await fn();
    } finally {
      // Small tail so the OS finishes delivering the click before the HUD can capture again.
      setTimeout(() => hit.agent--, 150);
    }
  },
  ask(title, detail) {
    if (!win) return Promise.resolve(false);
    const id = ++askId;
    return new Promise<boolean>((resolve) => {
      const t = setTimeout(() => finish(false), 65000);
      const finish = (ok: boolean) => {
        clearTimeout(t);
        asks.delete(id);
        hit.agent += held;
        resolve(ok);
      };
      // The question must be clickable even though it's asked in the middle of an agent mouse action.
      const held = hit.agent;
      hit.agent = 0;
      asks.set(id, finish);
      win!.webContents.send('fx', { type: 'ask', id, title, detail });
    });
  },
};

function createWindow() {
  const { bounds } = screen.getPrimaryDisplay();
  win = new BrowserWindow({
    ...bounds,
    enableLargerThanScreen: true, // macOS: allow covering the menu-bar area too
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); // every Space, over full-screen apps
    // macOS supports excluding a window from screen capture, so the AI sees the real desktop with no blink.
    win.setContentProtection(true);
  }
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  win.once('ready-to-show', () => {
    showOverlay();
    // Windows clamps new windows to the work area; re-apply so the overlay also covers the taskbar
    // and the HUD's 0-1000 grid matches the screen grid exactly.
    win?.setBounds(screen.getPrimaryDisplay().bounds);
  });
  win.on('closed', () => (win = null));
  win.on('minimize', () => {
    // Restoring inside the minimize event races Chromium's compositor and freezes the HUD
    // (animations stuck, nothing repaints). Restore on the next tick, then force a repaint.
    setTimeout(() => {
      if (!win) return;
      win.restore();
      showOverlay();
      win.webContents.invalidate();
    }, 60);
  });
  // Other always-on-top apps can push in front of the HUD; quietly reclaim the top spot.
  setInterval(() => win?.isVisible() && !win.isMinimized() && keepOnTop(), 5000);
  attachEditContextMenu(win);

  // Keep the overlay glued to the primary display if resolution / scaling changes.
  screen.on('display-metrics-changed', () => win?.setBounds(screen.getPrimaryDisplay().bounds));
}

// ---------- Offline wake-word model (Vosk small English, ~41 MB, downloaded once to .cache) ----------
const VOSK_URL = 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz';
const voskDir = () => path.join(dataDir(), 'models', 'vosk');
let voskDownload: Promise<void> | null = null;
function ensureVoskModel(onProgress: (pct: number) => void): Promise<void> {
  const file = path.join(voskDir(), 'model.tar.gz');
  if (fs.existsSync(file)) return Promise.resolve();
  voskDownload ??= (async () => {
    fs.mkdirSync(voskDir(), { recursive: true });
    const res = await fetch(VOSK_URL);
    if (!res.ok || !res.body) throw new Error(`Wake model download failed (${res.status})`);
    const total = Number(res.headers.get('content-length')) || 41_000_000;
    const tmp = file + '.part';
    const out = fs.createWriteStream(tmp);
    let got = 0, last = 0;
    for await (const chunk of res.body as any) {
      out.write(chunk);
      got += chunk.length;
      const pct = Math.floor((got / total) * 100);
      if (pct - last >= 5) onProgress((last = pct));
    }
    await new Promise<void>((r, j) => out.end((e: any) => (e ? j(e) : r())));
    fs.renameSync(tmp, file);
    onProgress(100);
  })().finally(() => (voskDownload = null));
  return voskDownload;
}

// ---------- Click-through ----------
// The renderer publishes where its clickable widgets are; we poll the real cursor at 60 Hz and
// stop being click-through only over them. Works no matter which app has focus.
const hit = { rects: [] as number[][], locked: false, capturing: false, agent: 0 };

/**
 * Source of truth is the window's real WS_EX_TRANSPARENT flag, not a cached value: Windows/Electron
 * can silently reset it (e.g. after a minimize → restore), which used to leave the HUD unclickable.
 */
function setCapture(on: boolean) {
  if (!win) return;
  const ignoring = isWindows ? !!(w32().GetWindowLongW(Number(win.getNativeWindowHandle().readBigUInt64LE(0)), -20) & 0x20) : !hit.capturing;
  hit.capturing = on;
  if (ignoring === !on) return;
  win.setIgnoreMouseEvents(!on);
}

/** Watch the screen (when the setting is on); JARVIS's own clicks don't count as news. */
function watch(on: boolean) {
  watchScreen(on, ctx, () => hit.agent > 0, () => getConfig().notifications !== 'off');
}

function startHitPolling() {
  setInterval(() => {
    try {
      guard.poll(asks.size ? null : cursorPos(), escapeDown());
    } catch {}
    if (!win || !win.isVisible() || hit.agent > 0) return setCapture(false);
    const c = screen.getCursorScreenPoint();
    const b = win.getBounds();
    const x = c.x - b.x, y = c.y - b.y;
    setCapture(hit.locked || hit.rects.some(([rx, ry, rw, rh]) => x >= rx && x < rx + rw && y >= ry && y < ry + rh));
  }, 16);
}

/**
 * Bring the overlay to the real foreground so typing and pasting reach it. Called right after
 * the user clicks a text field, so Windows allows the switch without any foreground-lock tricks
 * (an Alt tap here would toggle menu-key mode and corrupt the next keystroke).
 */
function focusOverlay() {
  if (!win) return;
  setCapture(true);
  if (isWindows) {
    try {
      const hwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0));
      if (Number(w32().GetForegroundWindow()) !== hwnd) w32().SetForegroundWindow(hwnd);
    } catch {}
  }
  if (!win.isFocused()) win.focus();
  win.webContents.focus();
}

/** Cut/Copy/Paste/Select-all on right-click in any text field. */
function attachEditContextMenu(w: BrowserWindow) {
  w.webContents.on('context-menu', (_e, p) => {
    if (!p.isEditable && !p.selectionText) return;
    Menu.buildFromTemplate(
      p.isEditable
        ? [
            { role: 'cut', enabled: p.editFlags.canCut },
            { role: 'copy', enabled: p.editFlags.canCopy },
            { role: 'paste', enabled: p.editFlags.canPaste },
            { type: 'separator' },
            { role: 'selectAll' },
          ]
        : [{ role: 'copy' }],
    ).popup({ window: w });
  });
}

/**
 * Precise screenshots must show the real desktop, not JARVIS. Windows can't exclude Electron's
 * transparent overlay from capture, so the window steps off-screen just for the screen copy:
 * move → DwmFlush (compositor drew a frame without it) → BitBlt → move back. Measured ~50 ms;
 * pixel conversion/resize/JPEG run after the HUD is back.
 */
function installCaptureGuard() {
  const SWP = 0x0001 | 0x0004 | 0x0010; // NOSIZE | NOZORDER | NOACTIVATE
  setCaptureGuard((fn) => {
    if (!win || !win.isVisible() || !isWindows) return fn();
    const hwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0));
    const r: any = {};
    w32().GetWindowRect(hwnd, r);
    try {
      w32().SetWindowPos(hwnd, 0, -32000, -32000, 0, 0, SWP);
      w32().DwmFlush(); // compositor has now presented a frame without the HUD (verified: clean shots)
      return fn();
    } finally {
      w32().SetWindowPos(hwnd, 0, r.left, r.top, 0, 0, SWP);
    }
  });
}

/** Restoring/showing a window drops it out of the topmost band on Windows — always re-assert. */
function keepOnTop() {
  win?.setAlwaysOnTop(true, 'screen-saver');
  win?.moveTop();
}

function showOverlay() {
  win?.showInactive();
  keepOnTop();
}

function toggleHud() {
  if (!win) return;
  if (win.isVisible()) return win.hide();
  showOverlay();
  win.webContents.send('hotkey', 'toggle-hud'); // renderer restores the full HUD (leaves mini mode)
}

/**
 * Arc-reactor tray icon (gold ring, red core) drawn as raw BGRA pixels with anti-aliased edges.
 * Windows can't load SVG into nativeImage, and drawing it avoids shipping an image file.
 */
function reactorIcon(size: number) {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const s = size / 32;
  const cover = (d: number, inner: number, outer: number) => Math.max(0, Math.min(1, d - inner + 0.5, outer - d + 0.5));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const ring = cover(d, 11 * s, 14.5 * s); // gold #ffc23d
      const core = cover(d, -1, 6 * s); // red #ff3b3b
      const a = Math.max(ring, core);
      if (!a) continue;
      const [r, g, b] = core >= ring ? [255, 59, 59] : [255, 194, 61];
      const i = (y * size + x) * 4;
      buf[i] = b;
      buf[i + 1] = g;
      buf[i + 2] = r;
      buf[i + 3] = Math.round(a * 255);
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function createTray() {
  // macOS menu-bar icons are ~18 pt; Windows tray icons 32 px.
  tray = new Tray(process.platform === 'darwin' ? reactorIcon(36).resize({ width: 18, height: 18 }) : reactorIcon(32));
  tray.setToolTip('JARVIS');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Show / Hide HUD   (${hotkeys.hud})`, click: toggleHud },
      { label: `Toggle microphone (${hotkeys.mic})`, click: () => hotkey('toggle-mic') },
      { label: `Toggle screen vision (${hotkeys.vision})`, click: () => hotkey('toggle-vision') },
      { type: 'separator' },
      { label: 'Quit', click: () => (quitOnPurpose(), app.quit()) },
    ]),
  );
  tray.on('click', toggleHud);
}

/** Active global shortcuts (first free combo from each fallback list). */
const hotkeys = { mic: '', hud: '', vision: '' };

function bindFirst(combos: string[], fn: () => void): string {
  for (const c of combos) if (globalShortcut.register(c, fn)) return c.replace('Control', 'Ctrl');
  console.warn(`All hotkeys taken: ${combos.join(', ')}`);
  return '';
}

const hotkey = (a: HotkeyAction) => {
  if (a !== 'toggle-hud' && win && !win.isVisible()) showOverlay();
  win?.webContents.send('hotkey', a);
};

function registerIpc() {
  ipcMain.handle('config:get', () => getConfig());
  ipcMain.handle('config:set', (_e, patch: Partial<AppConfig>) => {
    const cfg = setConfig(patch);
    setPace(cfg.cursorSpeed);
    if ('startWithWindows' in patch) startWithWindows(cfg.startWithWindows);
    if ('keepRunning' in patch) keepAlive(cfg.keepRunning);
    if ('watchScreen' in patch) watch(cfg.watchScreen);
    return cfg;
  });
  ipcMain.handle('app:hotkeys', () => hotkeys);

  // ---- People: faces & voices (biometrics stay on this PC, encrypted) ----
  ipcMain.handle('people:list', () => listPeople());
  ipcMain.handle('people:faces', () => faceDb());
  ipcMain.handle('people:addFaces', (_e, name: string, descriptors: number[][]) => addFaces(name, descriptors));
  ipcMain.handle('people:forget', (_e, name: string) => forgetPerson(name));
  const pcm = (buf: ArrayBuffer | Uint8Array) => new Int16Array(buf instanceof Uint8Array ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
  const voiceProgress = (pct: number) => win?.webContents.send('event', { type: 'voice-model', pct: Math.round(pct) });
  ipcMain.handle('voice:enroll', async (_e, name: string, audio: ArrayBuffer) => {
    await loadVoiceModel(voiceProgress);
    return addVoice(name, await embedVoice(pcm(audio)));
  });
  ipcMain.handle('voice:identify', async (_e, audio: ArrayBuffer) => {
    await loadVoiceModel(voiceProgress);
    const v = await embedVoice(pcm(audio));
    return { ...matchVoice(v), sex: voiceSex(v) };
  });
  const fetching = (pct: number) => win?.webContents.send('event', { type: 'voice-download', pct: Math.round(pct) });
  const which = (lang: string, gender: string) => [lang === 'ur' ? 'ur' : 'en', gender === 'female' ? 'female' : 'male'] as const;
  ipcMain.handle('voice:say', (_e, text: string, lang: string, gender: string, rate: number) => speak(String(text), ...which(lang, gender), Math.min(2, Math.max(0.5, Number(rate) || 1.08)), fetching));
  ipcMain.handle('voice:hear', (_e, audio: ArrayBuffer, id: number, final: boolean, conf: number) => hear(pcm(audio), Number(id) || 0, final !== false, Number(conf) || 0));
ipcMain.handle('voice:ears', async () => void (await prepareEars(fetching)));
ipcMain.handle('voice:prepare', async (_e, lang: string, gender: string) => void (await prepareVoice(...which(lang, gender), fetching)));
  // Connectors register their tools at startup; wait for them (capped) so the session sees them.
  ipcMain.handle('tools:manifest', async () => {
    await Promise.race([mcpReady, new Promise((r) => setTimeout(r, 25000))]);
    return manifest();
  });
  ipcMain.handle('mcp:status', () => mcpStatus());
  ipcMain.handle('mcp:open', () => shell.openPath(mcpFile()));
  ipcMain.handle('mcp:reload', async () => {
    mcpReady = connectMcp();
    return mcpReady;
  });
  ipcMain.handle('tools:exec', (_e, name: string, args: unknown) => execute(name, args, ctx));
  ipcMain.handle('stats:get', () => sampleStats());
  // Continuous vision stream: never hides the HUD (no flicker); precise tools take clean shots.
  // Unchanged frames are skipped (resent every 5 s), which saves tokens and bandwidth.
  let sent: Buffer | null = null, sentAt = 0;
  ipcMain.handle('screen:now', () => screenNow());
  ipcMain.handle('screen:map', () => screenMap().catch(() => ''));
  ipcMain.handle('screen:frame', (_e, force?: boolean) => {
    const now = snapshot();
    if (!force && now && sent && Date.now() - sentAt < 5000 && difference(now, sent) < 0.002) return null;
    sent = now;
    sentAt = Date.now();
    return captureFrame(1024, 60, false);
  });
  guard.onChange = (kind) => win?.webContents.send('fx', { type: 'control', kind });
  ipcMain.on('agent:begin', () => guard.begin());
  ipcMain.on('agent:stop', () => guard.block('stop'));
  ipcMain.on('agent:answer', (_e, id: number, ok: boolean) => asks.get(id)?.(!!ok));
  setMemoryListener(() => win?.webContents.send('event', { type: 'memory' }));
  ipcMain.handle('memory:list', () => listMemory());
  ipcMain.handle('memory:add', (_e, text: string, kind?: 'fact' | 'rule') => remember(String(text), kind === 'rule' ? 'rule' : 'fact'));
  ipcMain.handle('memory:learnText', (_e, title: string, text: string) => learnText(String(title), String(text)));
  ipcMain.handle('memory:learnFile', async () => {
    // The overlay sits above everything, so step behind the file picker while it is open.
    win?.setAlwaysOnTop(false);
    try {
      const r = await dialog.showOpenDialog({ title: 'Teach JARVIS a document', properties: ['openFile'], filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'txt', 'md', 'csv', 'json', 'html', 'htm', 'log'] }, { name: 'All files', extensions: ['*'] }] });
      return r.canceled || !r.filePaths[0] ? null : await learnFile(r.filePaths[0]);
    } finally {
      keepOnTop();
    }
  });
  ipcMain.handle('memory:forget', (_e, id: string) => forget(String(id)));
  ipcMain.handle('memory:relevant', (_e, text: string) => relevant(String(text)));
  ipcMain.handle('net:online', () => isOnline());
  ipcMain.handle('screen:has', (_e, name: string) => onScreen(String(name)));
  ipcMain.on('screen:readAhead', () => readAhead());
  ipcMain.handle('apps:match', (_e, name: string) => matchApp(String(name)));
  ipcMain.handle('local:detect', (_e, start?: boolean) => detectLocal(start !== false));
  ipcMain.handle('local:chat', (_e, id: string, req) => localChat(id, req, (text) => win?.webContents.send('fx', { type: 'local-text', id, text }), (call) => win?.webContents.send('fx', { type: 'local-call', id, call })));
  ipcMain.on('local:abort', (_e, id: string) => abortChat(id));
  ipcMain.on('local:active', (_e, on: boolean) => setOffline(!!on));
  ipcMain.handle('visual:put', (_e, id: string, html: string) => {
    visuals.set(id, html);
    return `visual://panel/${encodeURIComponent(id)}?v=${Date.now()}`;
  });
  ipcMain.on('hit:rects', (_e, rects: number[][]) => (hit.rects = rects));
  ipcMain.on('hit:lock', (_e, locked: boolean) => (hit.locked = locked));
  ipcMain.on('win:focus', () => focusOverlay());
  ipcMain.handle('clipboard:read', () => clipboard.readText());
  ipcMain.handle('wake:model', () => ensureVoskModel((pct) => win?.webContents.send('event', { type: 'wake-model', pct })));
  ipcMain.handle('context:boot', () => ({ history: recentTurns(14), desktop: desktopSummary(), activity: recentActivity(8), memory: listMemory(), os: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux' }));
  ipcMain.on('history:add', (_e, t) => addTurn(t));
  ipcMain.on('log', (_e, level, src, msg, detail) => log(level, src, msg, detail));
  ipcMain.handle('logs:open', () => shell.openPath(logDir()));
  ipcMain.handle('models:list', (_e, apiKey?: string) => listModels(apiKey?.trim() || getConfig().apiKey));
  ipcMain.on('win:hide', () => win?.hide());
  ipcMain.on('app:quit', () => (quitOnPurpose(), app.quit()));
  ipcMain.on('app:restart', () => {
    app.relaunch();
    app.exit(0);
  });
}

/**
 * macOS privacy permissions: microphone & camera prompt directly; Accessibility (mouse/keyboard/
 * windows) and Screen Recording (vision) need the user to tick JARVIS in System Settings.
 */
async function checkMacPermissions() {
  if (process.platform !== 'darwin') return;
  const notice = (title: string, text: string, pane: Parameters<typeof settingsPane>[0]) => {
    win?.webContents.send('event', { type: 'notice', title, text });
    shell.openExternal(settingsPane(pane)).catch(() => {});
  };
  await systemPreferences.askForMediaAccess('microphone').catch(() => false);
  if (!systemPreferences.isTrustedAccessibilityClient(false)) {
    systemPreferences.isTrustedAccessibilityClient(true); // shows the system prompt
    notice('Allow Accessibility', 'System Settings → Privacy & Security → Accessibility → turn on JARVIS (lets it click, type and manage windows). Then restart JARVIS.', 'accessibility');
    return;
  }
  if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {}); // registers JARVIS in the list
    notice('Allow Screen Recording', 'System Settings → Privacy & Security → Screen Recording → turn on JARVIS (lets it see your screen). Then restart JARVIS.', 'screen');
  }
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') app.dock?.hide(); // menu-bar app: the HUD + menu-bar icon are the UI
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');

  const faceModels = path.join(__dirname, '../models/face');
  protocol.handle('models', async (req) => {
    const u = new URL(req.url);
    const name = path.basename(decodeURIComponent(u.pathname)); // no traversal
    try {
      const dir = u.hostname === 'vosk' ? voskDir() : faceModels;
      const body = await fs.promises.readFile(path.join(dir, name));
      const type = name.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      return new Response(body, { headers: { 'content-type': type, 'access-control-allow-origin': '*' } });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });

  // Big ML downloads go next to the app (drive with room), not the roaming profile.

  protocol.handle('wakehost', async (req) => {
    const name = path.basename(new URL(req.url).pathname);
    if (name !== 'wake.html' && name !== 'wake-frame.js') return new Response('not found', { status: 404 });
    const body = await fs.promises.readFile(path.join(__dirname, '../renderer', name));
    return new Response(body, {
      headers: {
        'content-type': name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript',
        'content-security-policy': "default-src 'none'; script-src 'self' blob: 'unsafe-eval' 'wasm-unsafe-eval'; worker-src blob:; connect-src models: blob: data:",
      },
    });
  });

  protocol.handle('visual', (req) => {
    const id = decodeURIComponent(new URL(req.url).pathname.replace(/^\//, ''));
    const body = visuals.get(id) ?? '<p style="color:#0ff">Visual expired</p>';
    return new Response(body, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy':
          "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; style-src 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; font-src https://fonts.gstatic.com data:; img-src * data: blob:; connect-src https:",
      },
    });
  });

  hotkeys.mic = bindFirst(['Control+Alt+Space', 'Control+Shift+Space', 'Alt+Shift+J'], () => hotkey('toggle-mic'));
  hotkeys.hud = bindFirst(['Control+Alt+J', 'Alt+Shift+H'], toggleHud);
  hotkeys.vision = bindFirst(['Control+Alt+V', 'Alt+Shift+V'], () => hotkey('toggle-vision'));

  // Hidden menu (frameless window) that guarantees the standard edit shortcuts in every input.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'editMenu' }]));

  setPace(getConfig().cursorSpeed);
  const old = getConfig().memories;
  if (old?.length) {
    importOldMemories(old);
    setConfig({ memories: undefined });
  }
  setTimeout(warmMemory, 12000);
  registerIpc();
  createWindow();
  startHitPolling();
  createTray();
  warmAppIndex();
  setTimeout(() => uia.warm(), 1500);
  setTimeout(() => readScreen().catch(() => {}), 5000); // first use loads the text reader (~5 s)
  startDesktopWatch();
  win?.webContents.once('did-finish-load', () => setTimeout(() => checkMacPermissions(), 2500));
  mcpReady = connectMcp();
  setTimeout(() => startDeviceWatch(ctx), 3000);
  setTimeout(() => startNotificationWatch(ctx, () => getConfig().notifications), 4000);
  setTimeout(() => watch(getConfig().watchScreen), 3000);
  installCaptureGuard();
  if (!process.env.JARVIS_OFFLINE_TEST && !process.env.JARVIS_SELFTEST) startWithWindows(getConfig().startWithWindows);
  keepAlive(getConfig().keepRunning);
  // A crashed page comes back by itself.
  win?.webContents.on('render-process-gone', (_e, d) => {
    log('error', 'app', `The window stopped (${d.reason}); loading it again`);
    if (d.reason !== 'clean-exit') setTimeout(() => win?.reload(), 1000);
  });

  if (process.env.JARVIS_OFFLINE_TEST && win) import('./offline-test').then((m) => m.offlineTest(win!, ctx));
  if (process.env.JARVIS_SELFTEST && win) import('./selftest').then((m) => m.selfTest(win!, ctx));
});

app.on('second-instance', () => showOverlay());
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  disconnectMcp();
  closeBrowser();
  uia.stop();
});
app.on('window-all-closed', () => app.quit());
