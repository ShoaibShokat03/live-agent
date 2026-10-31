/**
 * Situational awareness + browser control: what is open (apps, window counts, browser windows,
 * tabs and URLs, taskbar), what is heavy (processes), and precise tab/navigation control.
 * Windows: UI Automation. macOS: Accessibility + AppleScript (exact tabs/URLs per browser).
 */
import { clipboard } from 'electron';
import { execFile } from 'node:child_process';
import { scanWindow, actOn, type UiaElement } from '../native/uia';
import { chord, isWindows, sleep, w32, type WinInfo } from '../native/win32';
import { isMac, jxa, macWindowAction } from '../native/mac';
import { isMacBrowserApp, listMacBrowsers, macBrowserAction } from '../native/mac-browser';
import { pressElement, scanElements, setElementText, type Element } from '../native/elements';
import { sampleStats } from '../stats';
import { appWindows, focusAny } from './windows';
import { recentActivity } from '../desktop-watch';
import { obj, type ToolDef } from './registry';

const BROWSERS: Record<string, string> = {
  'chrome.exe': 'Chrome', 'msedge.exe': 'Edge', 'firefox.exe': 'Firefox', 'brave.exe': 'Brave',
  'opera.exe': 'Opera', 'vivaldi.exe': 'Vivaldi',
};
const appName = (proc: string) => BROWSERS[proc.toLowerCase()] ?? proc.replace(/\.exe$/i, '');
const isBrowser = (w: WinInfo) => (isMac ? isMacBrowserApp(w.process) || /firefox/i.test(w.process) : !!BROWSERS[w.process.toLowerCase()]);

/** Chrome/Edge append hover-card info to tab names; keep just the page title. */
const tabTitle = (n: string) => n.replace(/\s+-\s+(Memory usage|Memory Saver|Audio playing|Network error|Crashed)\b.*$/i, '').trim();
const ADDRESS = /address and search bar|search or enter address|address bar|search with google or enter address/i;

interface BrowserInfo {
  id: number;
  browser: string;
  focused?: boolean;
  minimized?: boolean;
  url?: string;
  tabs: { index: number; title: string; active: boolean; url?: string }[];
}

// ---------------- Windows: tabs via UI Automation ----------------
async function inspectBrowser(w: WinInfo): Promise<BrowserInfo & { _tabEls: UiaElement[] }> {
  let els: UiaElement[] = [];
  try {
    els = await scanWindow(w.hwnd, 400);
  } catch {}
  const tabEls = els.filter((e) => e.t === 'TabItem' && e.n);
  const address = els.find((e) => e.t === 'Edit' && ADDRESS.test(e.n));
  const tabs = tabEls.map((e, k) => ({ index: k + 1, title: tabTitle(e.n), active: !!e.s }));
  if (tabs.length && !tabs.some((t) => t.active)) {
    const active = tabs.find((t) => w.title.startsWith(t.title));
    if (active) active.active = true;
  }
  return {
    id: w.hwnd,
    browser: appName(w.process),
    focused: w.focused,
    minimized: w.minimized,
    url: address?.v,
    tabs: tabs.length ? tabs : [{ index: 1, title: w.title.replace(/ - [^-]+$/, ''), active: true }],
    _tabEls: tabEls,
  };
}
const publicBrowser = ({ _tabEls, ...b }: BrowserInfo & { _tabEls?: unknown }) => b;

/** All browser windows with their tabs (both platforms). On macOS ids are "<browser>#<window>". */
async function allBrowsers(wins: WinInfo[]): Promise<BrowserInfo[]> {
  if (isMac) {
    const list = await listMacBrowsers().catch(() => []);
    return list.map((b) => ({ ...b, id: macBrowserId(b.browser, b.id) }));
  }
  const out: BrowserInfo[] = [];
  for (const w of wins.filter(isBrowser).slice(0, 6)) out.push(publicBrowser(await inspectBrowser(w)));
  return out;
}

/** macOS browser windows get stable numeric ids: browser slot * 100 + window index. */
const MAC_BROWSERS = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Vivaldi', 'Arc', 'Safari'];
const macBrowserId = (browser: string, win: number) => (MAC_BROWSERS.indexOf(browser) + 1) * 100 + win;
const fromMacBrowserId = (id: number) => ({ browser: MAC_BROWSERS[Math.floor(id / 100) - 1], win: id % 100 });

// ---------------- Processes ----------------
function processes(): Promise<{ name: string; count: number; memMB: number }[]> {
  return new Promise((resolve) => {
    if (isMac) {
      execFile('ps', ['-axo', 'rss=,comm='], { maxBuffer: 8 << 20 }, (err, out) => {
        if (err) return resolve([]);
        const agg = new Map<string, { count: number; mem: number }>();
        for (const line of out.split('\n')) {
          const m = line.trim().match(/^(\d+)\s+(.+)$/);
          if (!m) continue;
          const name = m[2].split('/').pop()!;
          const a = agg.get(name) ?? { count: 0, mem: 0 };
          a.count++;
          a.mem += Number(m[1]) / 1024;
          agg.set(name, a);
        }
        resolve([...agg].map(([name, a]) => ({ name, count: a.count, memMB: Math.round(a.mem) })).sort((x, y) => y.memMB - x.memMB));
      });
      return;
    }
    execFile('tasklist.exe', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve([]);
      const agg = new Map<string, { count: number; mem: number }>();
      for (const line of out.split(/\r?\n/)) {
        const cols = line.match(/"([^"]*)"/g)?.map((c) => c.slice(1, -1));
        if (!cols || cols.length < 5) continue;
        const mem = Number(cols[4].replace(/[^\d]/g, '')) / 1024;
        const a = agg.get(cols[0]) ?? { count: 0, mem: 0 };
        a.count++;
        a.mem += mem;
        agg.set(cols[0], a);
      }
      resolve([...agg].map(([name, a]) => ({ name, count: a.count, memMB: Math.round(a.mem) })).sort((x, y) => y.memMB - x.memMB));
    });
  });
}

async function pasteAndEnter(text: string) {
  const saved = await clipboard.readText().catch(() => '');
  await clipboard.writeText(text);
  await chord('ctrl+v');
  await sleep(60);
  await chord('enter');
  setTimeout(() => clipboard.writeText(saved).catch(() => {}), 300);
}

async function pickBrowserWindow(windowId?: number, browser?: string): Promise<WinInfo> {
  const wins = (await appWindows()).filter(isBrowser);
  if (!wins.length) throw new Error('No browser window is open (use open_url or open_app to start one)');
  if (windowId) {
    const w = wins.find((x) => x.hwnd === windowId);
    if (!w) throw new Error(`No browser window with id ${windowId} — call get_desktop_context for current ids`);
    return w;
  }
  const filtered = browser ? wins.filter((w) => appName(w.process).toLowerCase().includes(browser.toLowerCase())) : wins;
  if (!filtered.length) throw new Error(`No ${browser} window is open`);
  return filtered.find((w) => w.focused) ?? filtered.find((w) => !w.minimized) ?? filtered[0]; // z-order: topmost first
}

/** macOS: Dock items (running + pinned apps). */
async function dockItems(): Promise<string[]> {
  return jxa<string[]>(`const d = Application('System Events').processes.byName('Dock').lists[0].uiElements(); return JSON.stringify(d.map((e) => e.name()).filter(Boolean));`).catch(() => []);
}

export const contextTools: ToolDef[] = [
  {
    name: 'get_desktop_context',
    description:
      'Full picture of the computer right now: foreground window; every open app with its window count and titles; ' +
      'every browser window (Chrome/Edge/Safari/Firefox…) with its tabs, active tab and URL; open popups; taskbar/Dock items; recent window activity; ' +
      'the heaviest running programs; CPU/RAM. Call this FIRST for any request about apps, windows, browsers or tabs, and whenever you are unsure what is open.',
    parameters: obj({ include_processes: { type: 'boolean', default: true } }),
    timeoutMs: 45000,
    async run({ include_processes }) {
      if (!isWindows && !isMac) throw new Error('Windows or macOS only');
      const wins = await appWindows();
      const fg = wins.find((w) => w.focused);
      const groups = new Map<string, WinInfo[]>();
      for (const w of wins) groups.set(appName(w.process), [...(groups.get(appName(w.process)) ?? []), w]);
      const apps = [...groups]
        .map(([app, ws]) => ({ app, windows: ws.length, minimized: ws.filter((w) => w.minimized).length, titles: ws.slice(0, 6).map((w) => w.title.slice(0, 90)) }))
        .sort((a, b) => b.windows - a.windows);

      const browsers = await allBrowsers(wins);

      let taskbar: string[] = [];
      try {
        if (isMac) taskbar = await dockItems();
        else {
          const tb = await scanWindow(Number(w32().FindWindowW('Shell_TrayWnd', null)), 120);
          taskbar = tb.filter((e) => e.n && /Button|MenuItem|Pane/.test(e.t)).map((e) => e.n.replace(/\s+/g, ' ')).slice(0, 40);
        }
      } catch {}

      const s = sampleStats();
      const procs = include_processes ? (await processes()).slice(0, 12) : undefined;
      const popups = wins.filter((w) => w.dialog).map((w) => ({ app: appName(w.process), title: w.title, windowId: w.hwnd }));
      return {
        os: isMac ? 'macOS' : 'Windows',
        foreground: fg ? { app: appName(fg.process), title: fg.title, windowId: fg.hwnd } : 'desktop',
        popups: popups.length ? popups : undefined,
        recentActivity: recentActivity(15),
        openApps: apps,
        totalWindows: wins.length,
        browsers,
        [isMac ? 'dock' : 'taskbar']: taskbar,
        topProcesses: procs,
        system: { cpuPercent: s.cpu, ramUsedGB: +(s.memUsed / 1073741824).toFixed(1), ramTotalGB: +(s.memTotal / 1073741824).toFixed(1) },
      };
    },
  },
  {
    name: 'browser_control',
    description:
      "Control the user's own web browser precisely. Actions: list_tabs; switch_tab (by tab number or title text); close_tab; new_tab (optional url); " +
      'navigate (open url in the current tab); back; forward; reload; new_window; close_window. ' +
      'Targets the front browser window unless window_id (from get_desktop_context) or browser name is given.',
    parameters: obj(
      {
        action: {
          type: 'string',
          enum: ['list_tabs', 'switch_tab', 'close_tab', 'new_tab', 'navigate', 'back', 'forward', 'reload', 'new_window', 'close_window'],
        },
        tab: { type: 'string', description: 'Tab number (1 = leftmost) or part of its title' },
        url: { type: 'string', description: 'URL or search text for new_tab / navigate' },
        window_id: { type: 'integer', description: 'Browser window id from get_desktop_context' },
        browser: { type: 'string', description: 'Chrome, Edge, Safari, Firefox, Brave… (default: whichever is in front)' },
      },
      ['action'],
    ),
    timeoutMs: 30000,
    async run({ action, tab, url, window_id, browser }) {
      const fullUrl = url && !/^[a-z][a-z0-9+.-]*:/i.test(url) ? (/\s/.test(url) || !/\./.test(url) ? `https://www.google.com/search?q=${encodeURIComponent(url)}` : `https://${url}`) : url;
      if (isMac) return macBrowserControl(action, tab, fullUrl, window_id, browser);

      const w = await pickBrowserWindow(window_id, browser);
      if (action === 'list_tabs') {
        const all = (await appWindows()).filter(isBrowser);
        const list = [];
        for (const bw of window_id || browser ? [w] : all.slice(0, 6)) list.push(publicBrowser(await inspectBrowser(bw)));
        return { windows: list };
      }
      await focusAny(w);
      await sleep(120);
      const findTab = async () => {
        const info = await inspectBrowser(w);
        if (!tab) return { info, el: undefined, t: info.tabs.find((t) => t.active) };
        const n = Number(tab);
        const t = Number.isInteger(n) && n > 0 ? info.tabs[n - 1] : info.tabs.find((x) => x.title.toLowerCase().includes(tab.toLowerCase()));
        if (!t) throw new Error(`No tab matches "${tab}". Tabs: ${info.tabs.map((x) => `${x.index}. ${x.title}`).join(' | ')}`);
        return { info, el: info._tabEls[t.index - 1], t };
      };
      const select = async (el?: UiaElement) => {
        if (!el) return;
        const r = await actOn(el.i, 'invoke').catch(() => null);
        if (!r?.done) throw new Error('Could not switch to that tab');
        await sleep(120);
      };
      switch (action) {
        case 'switch_tab': {
          const { el, t } = await findTab();
          await select(el);
          return { switchedTo: t?.title };
        }
        case 'close_tab': {
          const { el, t } = await findTab();
          await select(el);
          await chord('ctrl+w');
          return { closed: t?.title };
        }
        case 'new_tab':
          await chord('ctrl+t');
          await sleep(150);
          if (fullUrl) await pasteAndEnter(fullUrl);
          return { opened: fullUrl ?? 'new tab' };
        case 'navigate':
          if (!fullUrl) throw new Error('navigate needs a url');
          await chord('ctrl+l');
          await sleep(80);
          await pasteAndEnter(fullUrl);
          return { navigated: fullUrl };
        case 'back': await chord('alt+left'); return 'back';
        case 'forward': await chord('alt+right'); return 'forward';
        case 'reload': await chord('f5'); return 'reloaded';
        case 'new_window':
          await chord('ctrl+n');
          await sleep(300);
          if (fullUrl) await pasteAndEnter(fullUrl);
          return { newWindow: true, url: fullUrl };
        case 'close_window':
          await chord('ctrl+shift+w');
          return { closedWindow: w.title };
      }
      throw new Error(`Unknown action ${action}`);
    },
  },
  {
    name: 'handle_popup',
    description:
      'Deal with popups and dialog boxes (message boxes, "Save changes?", Save As / Open, errors, confirmations, macOS sheets). ' +
      "list = show every open dialog with its message text, buttons and input fields; click = press a button by its label (e.g. 'Save', 'Don't Save', 'OK', 'Yes'); " +
      "type = put text in the dialog's input (e.g. a file name); close = dismiss it.",
    parameters: obj(
      {
        action: { type: 'string', enum: ['list', 'click', 'type', 'close'] },
        button: { type: 'string', description: 'Button label for click' },
        text: { type: 'string', description: 'Text for type' },
        window_id: { type: 'integer', description: 'Dialog id from list (default: the frontmost dialog)' },
      },
      ['action'],
    ),
    timeoutMs: 45000,
    async run({ action, button, text, window_id }, ctx) {
      const dialogs = (await appWindows()).filter((w) => w.dialog);
      if (!dialogs.length) return { popups: [], note: 'No popup/dialog windows are open.' };
      const read = async (w: WinInfo) => {
        const els = await scanElements(w.hwnd, 120, true).catch(() => [] as Element[]);
        return {
          windowId: w.hwnd,
          app: appName(w.process),
          title: w.title,
          message: els.filter((e) => e.t === 'Text' && e.n).map((e) => e.n).join(' ').slice(0, 600),
          buttons: els.filter((e) => /Button|SplitButton/.test(e.t) && e.n).map((e) => e.n),
          fields: els.filter((e) => e.t === 'Edit' || e.t === 'ComboBox').map((e) => ({ name: e.n, value: e.v ?? '' })),
          _els: els,
        };
      };
      if (action === 'list') {
        const out = [];
        for (const w of dialogs.slice(0, 5)) {
          const { _els, ...d } = await read(w);
          out.push(d);
        }
        return { popups: out };
      }
      const target = (window_id && dialogs.find((w) => w.hwnd === window_id)) || dialogs.find((w) => w.focused) || dialogs[0];
      if (action === 'close') {
        if (isMac) await macWindowAction(target.hwnd, 'close').catch(() => chord('escape'));
        else w32().PostMessageW(target.hwnd, 0x0010, 0, 0);
        return { closed: target.title };
      }
      await focusAny(target);
      await sleep(80);
      const d = await read(target);
      if (action === 'type') {
        const field = d._els.find((e) => e.t === 'Edit' || e.t === 'ComboBox');
        if (!field) throw new Error('This dialog has no text field');
        await setElementText(field, text ?? '', ctx.passthrough);
        return { typed: text, into: field.n || 'field', dialog: d.title };
      }
      if (!button) throw new Error(`Which button? Options: ${d.buttons.join(', ')}`);
      const norm = (x: string) => x.replace(/&/g, '').replace(/[’']/g, "'").toLowerCase().trim();
      const btn =
        d._els.find((e) => /Button/.test(e.t) && norm(e.n) === norm(button)) ??
        d._els.find((e) => /Button/.test(e.t) && norm(e.n).includes(norm(button)));
      if (!btn) throw new Error(`No "${button}" button. Options: ${d.buttons.join(', ')}`);
      await pressElement(btn, ctx.passthrough);
      return { pressed: btn.n, dialog: d.title, message: d.message.slice(0, 200) };
    },
  },
  {
    name: 'list_processes',
    description: 'Running programs grouped by name with instance counts and total memory (MB), heaviest first.',
    parameters: obj({ filter: { type: 'string', description: 'Only names containing this text' }, limit: { type: 'integer', default: 30, maximum: 200 } }),
    async run({ filter, limit }) {
      const all = await processes();
      const f = filter?.toLowerCase();
      const list = f ? all.filter((p) => p.name.toLowerCase().includes(f)) : all;
      return { totalPrograms: all.length, totalProcesses: all.reduce((n, p) => n + p.count, 0), processes: list.slice(0, limit) };
    },
  },
];

/** macOS browser control through AppleScript (exact tab ids, no keyboard guessing). */
async function macBrowserControl(action: string, tab: string | undefined, url: string | undefined, windowId?: number, browser?: string) {
  const all = await listMacBrowsers();
  if (!all.length) throw new Error('No supported browser window is open (Chrome, Edge, Brave, Vivaldi, Arc or Safari)');
  if (action === 'list_tabs') return { windows: all.map((b) => ({ ...b, id: macBrowserId(b.browser, b.id) })) };
  let target = all[0];
  if (windowId) {
    const { browser: b, win } = fromMacBrowserId(windowId);
    target = all.find((x) => x.browser === b && x.id === win) ?? target;
  } else if (browser) target = all.find((x) => x.browser.toLowerCase().includes(browser.toLowerCase())) ?? target;
  let tabIndex: number | undefined;
  if (tab) {
    const n = Number(tab);
    const t = Number.isInteger(n) && n > 0 ? target.tabs[n - 1] : target.tabs.find((x) => x.title.toLowerCase().includes(tab.toLowerCase()));
    if (!t) throw new Error(`No tab matches "${tab}". Tabs: ${target.tabs.map((x) => `${x.index}. ${x.title}`).join(' | ')}`);
    tabIndex = t.index;
  } else if (action === 'close_tab') tabIndex = target.tabs.find((t) => t.active)?.index;
  if ((action === 'navigate') && !url) throw new Error('navigate needs a url');
  await macBrowserAction(target.browser, target.id, action, tabIndex, url);
  return { action, browser: target.browser, tab: tabIndex ? target.tabs[tabIndex - 1]?.title : undefined, url };
}
