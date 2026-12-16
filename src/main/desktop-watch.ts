/**
 * Always-on desktop awareness: polls the window list every 2 s (≈5 ms per poll) and keeps a
 * timeline of what opened, closed or popped up — so JARVIS knows what is running, how many
 * windows each program has, and what just happened, without having to ask.
 */
import { isWindows, type WinInfo } from './native/win32';
import { isMac } from './native/mac';
import { appWindows } from './tools/windows';

export interface DesktopEvent {
  at: number;
  kind: 'opened' | 'closed' | 'popup' | 'focused';
  app: string;
  title: string;
  windowId: number;
}

const MAX_EVENTS = 80;
/** Called when another window comes to the front. */
export const watchers = { focus: () => {} };
const events: DesktopEvent[] = [];
let known = new Map<string, WinInfo>();
let lastFocus = '';
let started = false;
let polling = false;

export const appLabel = (proc: string) => proc.replace(/\.exe$/i, '');

/** Stable identity: Windows handles are stable; macOS window numbers are positional, so use app+title. */
const keyOf = (w: WinInfo) => (isMac ? `${w.pid}:${w.title}` : String(w.hwnd));

async function poll() {
  if (polling) return;
  polling = true;
  let now: WinInfo[];
  try {
    now = await appWindows();
  } catch {
    return;
  } finally {
    polling = false;
  }
  const next = new Map(now.map((w) => [keyOf(w), w]));
  const t = Date.now();
  if (started) {
    for (const [k, w] of next) {
      if (!known.has(k)) push({ at: t, kind: w.dialog ? 'popup' : 'opened', app: appLabel(w.process), title: w.title, windowId: w.hwnd });
    }
    for (const [k, w] of known) {
      if (!next.has(k)) push({ at: t, kind: 'closed', app: appLabel(w.process), title: w.title, windowId: w.hwnd });
    }
  }
  const fg = now.find((w) => w.focused);
  if (fg && keyOf(fg) !== lastFocus && started) push({ at: t, kind: 'focused', app: appLabel(fg.process), title: fg.title, windowId: fg.hwnd });
  const moved = !!fg && keyOf(fg) !== lastFocus;
  if (fg) lastFocus = keyOf(fg);
  if (moved) watchers.focus();
  known = next;
  started = true;
}

function push(e: DesktopEvent) {
  // Collapse rapid focus flips into the latest one.
  const last = events.at(-1);
  if (e.kind === 'focused' && last?.kind === 'focused' && e.at - last.at < 3000) events.pop();
  events.push(e);
  if (events.length > MAX_EVENTS) events.shift();
}

export function startDesktopWatch() {
  if (!isWindows && !isMac) return;
  poll();
  // Win32 enumeration takes ~5 ms; the macOS Accessibility walk is heavier, so poll less often.
  setInterval(poll, isMac ? 6000 : 2000);
}

const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};

export function recentActivity(limit = 15) {
  return events.slice(-limit).reverse().map((e) => `${ago(e.at)}: ${e.kind} ${e.app} — "${e.title.slice(0, 70)}"`);
}

export const currentWindows = () => [...known.values()];
export const openDialogs = () => currentWindows().filter((w) => w.dialog);

/** One-paragraph summary for the system prompt at (re)connect. */
export function desktopSummary(): string {
  const wins = currentWindows();
  if (!wins.length) return 'No application windows open.';
  const counts = new Map<string, number>();
  for (const w of wins) counts.set(appLabel(w.process), (counts.get(appLabel(w.process)) ?? 0) + 1);
  const fg = wins.find((w) => w.focused);
  const list = [...counts].sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a}${n > 1 ? ` ×${n}` : ''}`).join(', ');
  const dialogs = openDialogs();
  return `Open now (${wins.length} windows): ${list}.` + (fg ? ` In front: ${appLabel(fg.process)} — "${fg.title.slice(0, 60)}".` : '') +
    (dialogs.length ? ` Popups open: ${dialogs.map((d) => `${appLabel(d.process)} "${d.title}"`).join(', ')}.` : '');
}
