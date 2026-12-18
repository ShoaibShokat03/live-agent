/**
 * Keeps the buttons and fields of the window in front ready, so a click needs no fresh look.
 * The list is read when the user starts to speak, after every action and when another window comes
 * to the front; nothing is read while nobody uses JARVIS. It also makes actions wait for a program
 * or page that was opened a moment ago, instead of typing into the window behind it.
 */
import { watchers } from './desktop-watch';
import { guard, INPUT_TOOLS } from './guard';
import { scanElements, type Element } from './native/elements';
import { focusWindow, isWindows, openMenu, sleep } from './native/win32';
import { settle, snapshot } from './settle';
import { hooks } from './tools/registry';
import { resolveTarget } from './tools/ui';
import { findWindows } from './tools/windows';

const FRESH_MS = 20_000;
const IN_USE_MS = 120_000;
const LOADING_MS = 10_000;

let list: { hwnd: number; title: string; els: Element[]; at: number } | null = null;
let reading: Promise<void> | null = null;
let acting = 0;
let wantedAt = 0;

/** Read the window in front in the background. Cheap to call often. */
export function readAhead() {
  wantedAt = Date.now();
  if (!isWindows || acting || reading) return;
  reading = (async () => {
    const win = await resolveTarget('foreground');
    if (!win.hwnd || (list?.hwnd === win.hwnd && list.title === win.title && Date.now() - list.at < 1500)) return;
    const els = await scanElements(win.hwnd, 900, true, true);
    list = { hwnd: win.hwnd, title: win.title, els, at: Date.now() };
  })()
    .catch(() => {}) // a frozen app or no window: the next look reads it directly
    .finally(() => (reading = null));
}
watchers.focus = () => {
  if (Date.now() - wantedAt < IN_USE_MS) {
    const t = wantedAt;
    readAhead();
    wantedAt = t; // switching windows alone does not count as using JARVIS
  }
};

/** The list, if it still describes this window. */
export async function readyList(hwnd: number, title: string): Promise<Element[] | null> {
  await reading;
  return list && list.hwnd === hwnd && list.title === title && Date.now() - list.at < FRESH_MS ? list.els : null;
}

// ---------- the numbered map Gemma clicks from ----------
/** What a person would click or type into; text labels and decoration are left out. */
const ACTABLE = new Set(['Button', 'SplitButton', 'MenuItem', 'Hyperlink', 'TabItem', 'Edit', 'Document', 'ComboBox', 'ListItem', 'CheckBox', 'RadioButton', 'TreeItem', 'DataItem', 'Slider', 'Spinner']);
const SHORT: Record<string, string> = { Button: 'button', SplitButton: 'button', MenuItem: 'menu', Hyperlink: 'link', TabItem: 'tab', Edit: 'box', Document: 'text area', ComboBox: 'dropdown', ListItem: 'item', CheckBox: 'checkbox', RadioButton: 'option', TreeItem: 'item', DataItem: 'item', Slider: 'slider', Spinner: 'number box' };
/** Window chrome every app has; listing it only costs the model time. */
const CHROME = /^(minimi[sz]e|maximi[sz]e|restore|close|system|application|more options|help)$/i;
let mapped: { hwnd: number; els: Element[] } | null = null;

/**
 * A short numbered list of what can be clicked or typed into in the window in front, from the list
 * read ahead of time. The model answers with a number and the mouse goes straight there.
 */
export async function screenMap(max = 32, fresh = false): Promise<string> {
  if (!isWindows) return '';
  // An open menu is what the next click is for: list its items instead of the window behind it.
  const menu = openMenu();
  const win = menu ? { hwnd: menu, title: 'Open menu' } : await resolveTarget('foreground').catch(() => null);
  if (!win?.hwnd) return '';
  const els = (!fresh && !menu ? await readyList(win.hwnd, win.title) : null) ?? (await scanElements(win.hwnd, 900, true, true).catch(() => [] as Element[]));
  const seen = new Set<string>();
  const pick = els
    .filter((e) => e.en && e.w > 3 && e.h > 3 && ACTABLE.has(e.t) && (e.n.trim() || e.t === 'Edit' || e.t === 'Document') && !CHROME.test(e.n.trim()))
    .filter((e) => {
      const k = `${e.t}|${e.n}`;
      return !seen.has(k) && !!seen.add(k);
    })
    .sort((a, b) => Number(/Edit|Document|ComboBox/.test(b.t)) - Number(/Edit|Document|ComboBox/.test(a.t)) || a.y - b.y || a.x - b.x)
    .slice(0, max);
  if (!pick.length) return '';
  mapped = { hwnd: win.hwnd, els: pick };
  const name = (e: Element) => (e.n.trim() ? `"${e.n.trim().slice(0, 32)}"` : '(no name)');
  return `${win.title.slice(0, 50)}: ` + pick.map((e, i) => `[${i + 1}] ${SHORT[e.t] ?? e.t} ${name(e)}${(e as any).v ? ` = "${String((e as any).v).slice(0, 24)}"` : ''}`).join('; ');
}

/** An element from the last map, if that window is still the one in front. */
export async function mappedElement(n: number): Promise<Element | null> {
  const menu = openMenu();
  const win = menu ? { hwnd: menu } : await resolveTarget('foreground').catch(() => null);
  if (!mapped || !win || win.hwnd !== mapped.hwnd) return null;
  return mapped.els[n - 1] ?? null;
}

// ---------- waiting for what was just opened ----------
const OPENS = new Set(['open_app', 'open_url']);
const NEEDS_WINDOW = new Set([...INPUT_TOOLS, 'read_screen', 'look_at_screen', 'guide_user', 'scan_ui']);
let opening: { at: number; front: string; app: string; arrived: boolean } | null = null;

const front = async () => {
  const w = await resolveTarget('foreground').catch(() => null);
  return w ? `${w.hwnd}|${w.title}` : '';
};

/** Something was opened moments ago, so a missing button may simply not be there yet. */
export const stillLoading = () => !!opening && Date.now() - opening.at < LOADING_MS;

async function arrive() {
  const o = opening;
  if (!o || o.arrived || Date.now() - o.at > LOADING_MS) return;
  o.arrived = true;
  while (Date.now() - o.at < 6000) {
    if (guard.state) return;
    const now = await front();
    if (now && now !== o.front) return void (await settle(snapshot(), 1500));
    await sleep(120);
  }
  // Windows sometimes opens a program behind the others.
  const w = o.app && (await findWindows(o.app).catch(() => []))[0];
  if (w) {
    focusWindow(w.hwnd);
    await sleep(250);
  }
}

hooks.before = async (name, args) => {
  if (!isWindows) return;
  acting++;
  if (OPENS.has(name)) opening = { at: Date.now(), front: await front(), app: name === 'open_app' ? String(args?.name ?? '') : '', arrived: false };
  else if (NEEDS_WINDOW.has(name)) await arrive();
};
hooks.after = (name) => {
  if (!isWindows) return;
  acting--;
  if (INPUT_TOOLS.has(name) || name === 'window_control') readAhead();
};
