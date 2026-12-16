/**
 * Keeps the buttons and fields of the window in front ready, so a click needs no fresh look.
 * The list is read when the user starts to speak, after every action and when another window comes
 * to the front; nothing is read while nobody uses JARVIS. It also makes actions wait for a program
 * or page that was opened a moment ago, instead of typing into the window behind it.
 */
import { watchers } from './desktop-watch';
import { guard, INPUT_TOOLS } from './guard';
import { scanElements, type Element } from './native/elements';
import { focusWindow, isWindows, sleep } from './native/win32';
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
