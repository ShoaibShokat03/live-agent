import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { screen, shell } from 'electron';
import { sizeToPhysical, toNormalized, toPhysical } from '../coords';
import { chord, focusWindow, isWindows, listWindows, sleep, SW, w32, type WinInfo } from '../native/win32';
import { isMac, jxa, listMacWindows, macWindowAction, osa } from '../native/mac';
import { obj, type ToolDef } from './registry';
import { resolvePath } from './files';

// ---------- App index: Windows Start menu (incl. Store apps) / macOS app bundles ----------
interface StartApp { name: string; id: string }
let appIndex: Promise<StartApp[]> | null = null;

export function warmAppIndex() {
  if (appIndex) return;
  if (isWindows) {
    appIndex = new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress'],
        { windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve([]);
          try {
            const raw = JSON.parse(stdout);
            resolve((Array.isArray(raw) ? raw : [raw]).map((a: any) => ({ name: a.Name, id: a.AppID })));
          } catch {
            resolve([]);
          }
        },
      );
    });
  } else if (isMac) {
    appIndex = new Promise((resolve) =>
      execFile('mdfind', ["kMDItemContentType == 'com.apple.application-bundle'"], { maxBuffer: 16 << 20 }, (err, out) =>
        resolve(err ? [] : out.split('\n').filter(Boolean).map((p) => ({ name: p.split('/').pop()!.replace(/\.app$/, ''), id: p }))),
      ),
    );
  }
}

/** "display settings" -> the Settings page itself. */
const SETTINGS_PAGES: Record<string, string> = {
  display: 'display', screen: 'display', brightness: 'display', resolution: 'display', sound: 'sound', audio: 'sound', volume: 'sound',
  bluetooth: 'bluetooth', wifi: 'network-wifi', 'wi fi': 'network-wifi', network: 'network', internet: 'network', vpn: 'network-vpn',
  hotspot: 'network-mobilehotspot', 'airplane mode': 'network-airplanemode', battery: 'batterysaver', power: 'powersleep', sleep: 'powersleep',
  notifications: 'notifications', apps: 'appsfeatures', 'default apps': 'defaultapps', privacy: 'privacy', camera: 'privacy-webcam',
  microphone: 'privacy-microphone', update: 'windowsupdate', 'windows update': 'windowsupdate', mouse: 'mousetouchpad', touchpad: 'devices-touchpad',
  keyboard: 'typing', typing: 'typing', 'date and time': 'dateandtime', time: 'dateandtime', date: 'dateandtime', language: 'regionlanguage',
  region: 'regionlanguage', background: 'personalization-background', wallpaper: 'personalization-background', personalization: 'personalization',
  themes: 'themes', colors: 'colors', 'dark mode': 'colors', storage: 'storagesense', 'night light': 'nightlight', printers: 'printers',
  about: 'about', account: 'yourinfo', accounts: 'yourinfo', 'lock screen': 'lockscreen', taskbar: 'taskbar', 'focus assist': 'quiethours',
  'start menu': 'personalization-start', fonts: 'fonts', 'speech': 'speech', 'mobile': 'mobile-devices', 'phone': 'mobile-devices',
};
function settingsPage(name: string): string | null {
  const n = norm(name).replace(/^(the|my|open) /, '');
  const m = n.match(/^(.+?) settings?$/) ?? n.match(/^settings? (?:for |of )?(.+)$/);
  return m ? SETTINGS_PAGES[m[1].replace(/ (page|options)$/, '')] ?? null : null;
}

/** Wait until the app's window is really there, so the next step does not type into nothing. */
async function waitForWindow(name: string, before: Set<number>, ms = 9000): Promise<string | undefined> {
  if (!isWindows) return;
  const want = norm(name).split(' ')[0];
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await sleep(250);
    let ws: WinInfo[];
    try {
      ws = listWindows();
    } catch {
      return;
    }
    const fresh = ws.find((w) => !before.has(w.hwnd) && !/^electron/i.test(w.process));
    const match = ws.find((w) => w.focused && (norm(w.title).includes(want) || norm(w.process).includes(want)));
    const win = fresh ?? match;
    if (win) {
      await sleep(fresh ? 900 : 250); // a new window draws its contents just after it appears
      return win.title;
    }
  }
}
const windowsNow = () => {
  try {
    return new Set(isWindows ? listWindows().map((w) => w.hwnd) : []);
  } catch {
    return new Set<number>();
  }
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

function score(query: string, candidate: string): number {
  const q = norm(query), c = norm(candidate);
  if (!q || !c) return 0;
  if (c === q) return 100;
  if (c.startsWith(q)) return 80;
  if (c.split(' ').some((w) => w.startsWith(q))) return 70;
  if (c.includes(q)) return 60;
  const qt = q.split(' ');
  const hits = qt.filter((t) => c.includes(t)).length;
  return hits ? (hits / qt.length) * 50 : 0;
}

const ALIASES: Record<string, string> = isMac
  ? {
      settings: 'System Settings', 'system settings': 'System Settings', terminal: 'Terminal', files: 'Finder', finder: 'Finder',
      'file explorer': 'Finder', explorer: 'Finder', calculator: 'Calculator', notepad: 'TextEdit', 'text editor': 'TextEdit',
      'task manager': 'Activity Monitor', 'activity monitor': 'Activity Monitor', chrome: 'Google Chrome', edge: 'Microsoft Edge',
      vscode: 'Visual Studio Code', 'vs code': 'Visual Studio Code', music: 'Music', mail: 'Mail', safari: 'Safari',
    }
  : {
      settings: 'ms-settings:', 'windows settings': 'ms-settings:', 'task manager': 'taskmgr',
      terminal: 'wt', 'command prompt': 'cmd', cmd: 'cmd', powershell: 'powershell', explorer: 'explorer',
      'file explorer': 'explorer', files: 'explorer', notepad: 'notepad', calculator: 'calc', paint: 'mspaint',
      'control panel': 'control', 'snipping tool': 'snippingtool',
    };

/** An installed app (or known alias) that clearly matches the spoken name, else null. */
export async function matchApp(name: string): Promise<string | null> {
  if (ALIASES[norm(name)]) return name;
  warmAppIndex();
  const best = ((await appIndex) ?? []).map((a) => ({ a, s: score(name, a.name) })).sort((x, y) => y.s - x.s)[0];
  return best && best.s >= 70 ? best.a.name : null;
}

function startDetached(cmd: string, args: string[]) {
  const p = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
  p.on('error', () => {});
  p.unref();
}

const run = (cmd: string, args: string[]) =>
  new Promise<void>((res, rej) => execFile(cmd, args, { windowsHide: true }, (e, _o, err) => (e ? rej(new Error(String(err || e.message).trim())) : res())));

// ---------- Window listing (both platforms) ----------
/** User app windows (excluding the JARVIS overlay), front-to-back. */
export async function appWindows(): Promise<WinInfo[]> {
  if (isMac) {
    const wins = await listMacWindows();
    return wins
      .filter((w) => w.pid !== process.pid)
      .map((w) => ({
        hwnd: w.id, title: w.title, process: w.app, pid: w.pid, rect: w.rect, minimized: w.minimized, maximized: false,
        focused: w.focused, cls: '', owner: 0, dialog: w.dialog,
      }));
  }
  return listWindows().filter((w) => w.pid !== process.pid);
}

export async function findWindows(target: string): Promise<WinInfo[]> {
  const all = await appWindows();
  const ranked = all
    .map((w) => ({ w, s: Math.max(score(target, w.title), score(target, w.process.replace(/\.exe$/i, ''))) }))
    .filter((r) => r.s >= 50)
    .sort((a, b) => b.s - a.s || Number(b.w.focused) - Number(a.w.focused));
  return ranked.map((r) => r.w);
}

/** Window rect → 0-1000 grid (Windows rects are physical pixels, macOS rects are points = DIP). */
const describe = (w: WinInfo) => {
  const tl = isMac ? dipToGrid(w.rect.x, w.rect.y) : toNormalized(w.rect.x, w.rect.y);
  const br = isMac ? dipToGrid(w.rect.x + w.rect.w, w.rect.y + w.rect.h) : toNormalized(w.rect.x + w.rect.w, w.rect.y + w.rect.h);
  return {
    id: w.hwnd, title: w.title, process: w.process, focused: w.focused,
    state: w.minimized ? 'minimized' : w.maximized ? 'maximized' : 'normal',
    box: { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y },
  };
};

function dipToGrid(x: number, y: number) {
  const b = screen.getPrimaryDisplay().bounds;
  return { x: Math.round(((x - b.x) / b.width) * 1000), y: Math.round(((y - b.y) / b.height) * 1000) };
}

/** Usable desktop area (excludes the taskbar / menu bar & Dock) on the 0-1000 grid. */
function workArea() {
  const d = screen.getPrimaryDisplay();
  const k = (v: number, total: number) => (v / total) * 1000;
  return {
    x: k(d.workArea.x - d.bounds.x, d.bounds.width),
    y: k(d.workArea.y - d.bounds.y, d.bounds.height),
    width: k(d.workArea.width, d.bounds.width),
    height: k(d.workArea.height, d.bounds.height),
  };
}

type Box = { x: number; y: number; width: number; height: number };
const part = (fx: number, fy: number, fw: number, fh: number) => (): Box => {
  const w = workArea();
  return { x: w.x + w.width * fx, y: w.y + w.height * fy, width: w.width * fw, height: w.height * fh };
};

/** Snap layouts (fractions of the work area). */
const PRESETS = {
  left: part(0, 0, 0.5, 1),
  right: part(0.5, 0, 0.5, 1),
  top: part(0, 0, 1, 0.5),
  bottom: part(0, 0.5, 1, 0.5),
  top_left: part(0, 0, 0.5, 0.5),
  top_right: part(0.5, 0, 0.5, 0.5),
  bottom_left: part(0, 0.5, 0.5, 0.5),
  bottom_right: part(0.5, 0.5, 0.5, 0.5),
  center: part(0.15, 0.1, 0.7, 0.8),
  small: part(0.3, 0.25, 0.4, 0.5),
  large: part(0.05, 0.04, 0.9, 0.92),
  left_third: part(0, 0, 1 / 3, 1),
  center_third: part(1 / 3, 0, 1 / 3, 1),
  right_third: part(2 / 3, 0, 1 / 3, 1),
};

/** Move/resize a window to a box on the 0-1000 grid (restoring it first if min/maximized). */
async function placeWindow(w: WinInfo, box: Box) {
  if (isMac) {
    const b = screen.getPrimaryDisplay().bounds;
    await macWindowAction(w.hwnd, 'move', {
      x: b.x + (box.x / 1000) * b.width,
      y: b.y + (box.y / 1000) * b.height,
      w: (box.width / 1000) * b.width,
      h: (box.height / 1000) * b.height,
    });
    return;
  }
  const a = w32();
  if (w.minimized || w.maximized) a.ShowWindow(w.hwnd, SW.restore);
  const p = toPhysical(box.x, box.y);
  const sz = sizeToPhysical(box.width, box.height);
  a.MoveWindow(w.hwnd, Math.round(p.x), Math.round(p.y), sz.w, sz.h, true);
}

/** Bring a window to the front (both platforms). */
export async function focusAny(w: WinInfo) {
  if (isMac) await macWindowAction(w.hwnd, 'focus');
  else focusWindow(w.hwnd);
}

/** Target by numeric window id (from get_desktop_context) or by title/app name. */
async function resolveWindows(target: string): Promise<WinInfo[]> {
  const id = Number(target);
  if (Number.isInteger(id) && id > 0) return (await appWindows()).filter((w) => w.hwnd === id);
  return findWindows(target);
}

async function windowAction(w: WinInfo, action: string, box?: Box) {
  if (isMac) {
    if (action === 'move' || action === 'layout') return placeWindow(w, box!);
    if (action === 'maximize') return placeWindow(w, PRESETS.large().width ? { ...workArea() } : PRESETS.large());
    return macWindowAction(w.hwnd, action as any);
  }
  const a = w32();
  switch (action) {
    case 'focus': focusWindow(w.hwnd); break;
    case 'minimize': a.ShowWindow(w.hwnd, SW.minimize); break;
    case 'maximize': a.ShowWindow(w.hwnd, SW.maximize); break;
    case 'restore': a.ShowWindow(w.hwnd, SW.restore); break;
    case 'close': a.PostMessageW(w.hwnd, 0x0010, 0, 0); break; // WM_CLOSE
    case 'fullscreen':
      focusWindow(w.hwnd);
      await sleep(120);
      await chord('f11');
      break;
    case 'move':
    case 'layout':
      await placeWindow(w, box!);
      if (action === 'layout') focusWindow(w.hwnd);
      break;
  }
}

export const windowTools: ToolDef[] = [
  {
    name: 'open_app',
    description:
      'Launch an application by name (e.g. "chrome", "spotify", "vs code", "calculator", "settings"), or open a file/folder path with its default app.',
    parameters: obj({ name: { type: 'string', description: 'App name or a file/folder path' } }, ['name']),
    timeoutMs: 15000,
    async run({ name }) {
      const asPath = resolvePath(name);
      if (/[\\/:]/.test(name) && fs.existsSync(asPath)) {
        const err = await shell.openPath(asPath);
        if (err) throw new Error(err);
        return { opened: asPath };
      }
      const alias = ALIASES[norm(name)];
      if (isMac) {
        const appName = alias ?? name;
        try {
          await run('open', ['-a', appName]);
          return { launched: appName };
        } catch {
          warmAppIndex();
          const best = ((await appIndex) ?? []).map((a) => ({ a, s: score(name, a.name) })).filter((r) => r.s >= 50).sort((x, y) => y.s - x.s)[0];
          if (!best) throw new Error(`No app named "${name}" found`);
          await run('open', [best.a.id]);
          return { launched: best.a.name };
        }
      }
      const before = windowsNow();
      const page = settingsPage(name);
      if (page) {
        await shell.openExternal(`ms-settings:${page}`);
        return { launched: `${name}`, window: await waitForWindow('settings', before) };
      }
      if (alias) {
        if (alias.endsWith(':')) await shell.openExternal(alias);
        else startDetached('cmd.exe', ['/c', 'start', '""', alias]);
        return { launched: name, window: await waitForWindow(name, before) };
      }
      warmAppIndex();
      const apps = (await appIndex) ?? [];
      const best = apps
        .map((a) => ({ a, s: score(name, a.name) }))
        .filter((r) => r.s >= 50)
        .sort((x, y) => y.s - x.s)[0];
      if (best) {
        startDetached('explorer.exe', [`shell:AppsFolder\\${best.a.id}`]);
        return { launched: best.a.name, window: await waitForWindow(best.a.name, before) };
      }
      // A made-up name run as a command only opens an empty console window.
      if (/\s/.test(name.trim())) throw new Error(`There is no app called "${name}" on this PC. For a website use open_website; for a setting say which one.`);
      startDetached('cmd.exe', ['/c', 'start', '""', name]);
      return { launched: name, note: 'Not found in Start menu; attempted direct launch' };
    },
  },
  {
    name: 'open_url',
    description: 'Open a website in the default browser. For a web search, pass a Google search URL.',
    parameters: obj({ url: { type: 'string' } }, ['url']),
    async run({ url }) {
      const u = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
      if (!/^(https?|mailto|ms-[a-z-]+|spotify|steam|zoommtg|x-apple[a-z.-]*):/i.test(u)) throw new Error('Unsupported URL scheme');
      await shell.openExternal(u);
      return { opened: u };
    },
  },
  {
    name: 'list_windows',
    description: 'List open application windows with title, process, state and on-screen box (0-1000 grid).',
    parameters: obj({}),
    timeoutMs: 40000,
    run: async () => (await appWindows()).map(describe),
  },
  {
    name: 'window_control',
    description:
      'Control an app window or popup (by title, app name, or window id from get_desktop_context): focus, minimize, maximize, restore, close, ' +
      'fullscreen, move/resize to exact x,y,width,height (0-1000 grid), or snap to a layout preset ' +
      '(left, right, top, bottom halves; top_left, top_right, bottom_left, bottom_right quarters; center; small; large; left_third, center_third, right_third).',
    parameters: obj(
      {
        target: { type: 'string', description: 'Window title, app name (e.g. "chrome", "notepad") or numeric window id' },
        action: { type: 'string', enum: ['focus', 'minimize', 'maximize', 'restore', 'close', 'fullscreen', 'move', 'layout'] },
        preset: { type: 'string', enum: Object.keys(PRESETS), description: 'For action=layout' },
        x: { type: 'number', minimum: 0, maximum: 1000 },
        y: { type: 'number', minimum: 0, maximum: 1000 },
        width: { type: 'number', minimum: 50, maximum: 1000 },
        height: { type: 'number', minimum: 50, maximum: 1000 },
        all: { type: 'boolean', default: false, description: 'Apply to every matching window' },
      },
      ['target', 'action'],
    ),
    timeoutMs: 40000,
    async run({ target, action, preset, x, y, width, height, all }) {
      const matches = await resolveWindows(target);
      if (!matches.length) throw new Error(`No open window matches "${target}" — call get_desktop_context`);
      const list = all ? matches : [matches[0]];
      for (const w of list) {
        let box: Box | undefined;
        if (action === 'move') {
          const cur = describe(w).box;
          box = { x: x ?? cur.x, y: y ?? cur.y, width: width ?? cur.width, height: height ?? cur.height };
        }
        if (action === 'layout') {
          if (!preset) throw new Error('layout needs a preset');
          box = PRESETS[preset as keyof typeof PRESETS]();
        }
        await windowAction(w, action, box);
      }
      return { action, preset, windows: list.map((w) => w.title) };
    },
  },
  {
    name: 'arrange_windows',
    description:
      'Arrange several windows at once: side_by_side (columns), grid, stack (rows), or cascade. targets = app names/titles/ids; ' +
      'omit targets to arrange all visible app windows (max 9).',
    parameters: obj(
      {
        layout: { type: 'string', enum: ['side_by_side', 'grid', 'stack', 'cascade'] },
        targets: { type: 'array', items: { type: 'string' } },
      },
      ['layout'],
    ),
    timeoutMs: 60000,
    async run({ layout, targets }) {
      const wins: WinInfo[] = [];
      if (targets?.length) {
        for (const t of targets as string[]) {
          const w = (await resolveWindows(t)).find((x) => !wins.some((y) => y.hwnd === x.hwnd));
          if (w) wins.push(w);
        }
      } else wins.push(...(await appWindows()).filter((w) => !w.minimized && !w.dialog).slice(0, 9));
      if (!wins.length) throw new Error('No windows to arrange');
      const wa = workArea();
      const n = wins.length;
      for (const [i, w] of wins.entries()) {
        let box: Box;
        if (layout === 'side_by_side') box = { x: wa.x + (i * wa.width) / n, y: wa.y, width: wa.width / n, height: wa.height };
        else if (layout === 'stack') box = { x: wa.x, y: wa.y + (i * wa.height) / n, width: wa.width, height: wa.height / n };
        else if (layout === 'grid') {
          const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
          box = { x: wa.x + (i % cols) * (wa.width / cols), y: wa.y + Math.floor(i / cols) * (wa.height / rows), width: wa.width / cols, height: wa.height / rows };
        } else box = { x: wa.x + i * 30, y: wa.y + i * 40, width: wa.width * 0.6, height: wa.height * 0.65 };
        await placeWindow(w, box);
      }
      return { layout, windows: wins.map((w) => w.title) };
    },
  },
  {
    name: 'close_app',
    description: 'Close an application gracefully (like clicking X / Quit). force=true kills the process immediately (unsaved work is lost).',
    parameters: obj(
      { name: { type: 'string' }, force: { type: 'boolean', default: false } },
      ['name'],
    ),
    timeoutMs: 30000,
    async run({ name, force }) {
      const matches = await findWindows(name);
      if (!matches.length) throw new Error(`No open window matches "${name}"`);
      const procName = matches[0].process;
      const targets = matches.filter((w) => w.process === procName);
      const pids = [...new Set(targets.map((w) => w.pid))];
      if (isMac) {
        if (force) await run('kill', ['-9', ...pids.map(String)]);
        else await osa(`tell application ${JSON.stringify(procName)} to quit`);
        return { closed: procName, windows: targets.length, force };
      }
      if (force) {
        await run('taskkill.exe', ['/F', '/T', ...pids.flatMap((p) => ['/PID', String(p)])]);
      } else {
        for (const w of targets) w32().PostMessageW(w.hwnd, 0x0010, 0, 0);
        await sleep(300);
      }
      return { closed: procName, windows: targets.length, force };
    },
  },
];

/**
 * If JARVIS's own HUD holds the keyboard (e.g. the user just typed in it), hand the foreground
 * back to the topmost app window so the AI's typing and shortcuts land where the user expects.
 */
export async function ensureAppForeground() {
  if (isMac) {
    const front = await jxa<number>(`return String(Application('System Events').processes.whose({ frontmost: true })[0].unixId());`).catch(() => 0);
    if (Number(front) !== process.pid) return;
    const top = (await appWindows()).find((w) => !w.minimized);
    if (top) {
      await macWindowAction(top.hwnd, 'focus');
      await sleep(120);
    }
    return;
  }
  if (!isWindows) return;
  const pid = [0];
  w32().GetWindowThreadProcessId(Number(w32().GetForegroundWindow()), pid);
  if (pid[0] !== process.pid) return;
  const top = (await appWindows()).find((w) => !w.minimized);
  if (top) {
    focusWindow(top.hwnd);
    await sleep(80);
  }
}
