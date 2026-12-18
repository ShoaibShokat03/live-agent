/**
 * Watches the screen the way a person glances at it. Every second it notes which window is in
 * front, what opened, closed, switched or popped up, and whether the picture is moving.
 *
 * A small local model on a laptop processor cannot take a video stream, so this running log, plus
 * a fresh picture whenever the user asks about the screen, gives it the same sense of "what is
 * happening right now". Error popups and frozen apps are pointed out without being asked.
 * Nothing here leaves the PC.
 */
import { log } from './logger';
import { isWindows, listWindows, type WinInfo } from './native/win32';
import { difference, snapshot } from './settle';
import type { ToolContext } from './tools/registry';

interface Seen {
  at: number;
  text: string;
}

const KEEP = 30;
const TROUBLE = /\b(error|failed|failure|warning|problem|crash(ed)?|cannot|can't|couldn't|unable|denied|not responding|stopped working|virus|threat)\b/i;
/** JARVIS's own windows, and shell surfaces that come and go by themselves. */
const IGNORE = /^(electron|jarvis|searchhost|startmenuexperiencehost|shellexperiencehost|textinputhost|lockapp)(\.exe)?$/i;

const events: Seen[] = [];
let timer: ReturnType<typeof setInterval> | undefined;
let windows = new Map<number, WinInfo>();
let front = 0;
let picture: Buffer | null = null;
let movingSince = 0;
let agentAt = 0;
const told = new Set<string>();

const app = (w: WinInfo) => {
  const exe = w.process.replace(/\.exe$/i, '');
  const known: Record<string, string> = { chrome: 'Chrome', msedge: 'Edge', firefox: 'Firefox', notepad: 'Notepad', explorer: 'File Explorer', winword: 'Word', excel: 'Excel', powerpnt: 'PowerPoint', code: 'VS Code', calculatorapp: 'Calculator', whatsapp: 'WhatsApp', applicationframehost: '' };
  const name = known[exe.toLowerCase()];
  return name === '' || !exe ? w.title.split(' - ').pop()!.trim() : name ?? exe;
};
const cut = (s: string, n = 70) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const label = (w: WinInfo) => {
  const a = app(w);
  const t = w.title.replace(new RegExp(`\\s*[-–—|]\\s*(Google Chrome|Microsoft\\u200b? ?Edge|Mozilla Firefox|${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})$`, 'i'), '').trim();
  return t && t !== a ? `${a}: "${cut(t)}"` : a;
};
function note(text: string) {
  if (events.at(-1)?.text === text) return;
  events.push({ at: Date.now(), text });
  if (events.length > KEEP) events.shift();
}
const ago = (at: number) => {
  const s = Math.round((Date.now() - at) / 1000);
  return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
};

function tick(ctx: ToolContext, agentBusy: () => boolean, alerts: () => boolean) {
  if (agentBusy()) agentAt = Date.now();
  let list: WinInfo[];
  try {
    list = listWindows().filter((w) => !IGNORE.test(w.process) && w.title.trim());
  } catch {
    return;
  }
  const now = new Map(list.map((w) => [w.hwnd, w]));
  const first = !windows.size;
  const ours = Date.now() - agentAt < 5000; // JARVIS's own actions open windows too: no alerts for those
  const alert = (key: string, text: string) => {
    if (ours || !alerts() || told.has(key)) return;
    told.add(key);
    log('info', 'watch', text);
    ctx.emit('event', { type: 'screen', text });
  };
  if (!first) {
    for (const w of list) {
      const old = windows.get(w.hwnd);
      if (!old) {
        if (w.dialog) {
          const owner = windows.get(w.owner) ?? now.get(w.owner);
          note(`A popup appeared${owner ? ` over ${app(owner)}` : ''}: "${cut(w.title)}"`);
          if (TROUBLE.test(w.title)) alert(`pop${w.hwnd}`, `A popup${owner ? ` in ${app(owner)}` : ''} says: ${cut(w.title, 120)}`);
        } else note(`Opened ${label(w)}`);
      } else if (old.title !== w.title) {
        if (/not responding/i.test(w.title) && !/not responding/i.test(old.title)) {
          note(`${app(w)} stopped responding`);
          alert(`hang${w.hwnd}${Date.now() >> 16}`, `${app(w)} is not responding.`);
        } else if (w.focused) note(`${app(w)} now shows "${cut(w.title)}"`);
      }
    }
    for (const [h, w] of windows) if (!now.has(h) && !w.dialog) note(`Closed ${label(w)}`);
  }
  const fg = list.find((w) => w.focused);
  if (fg && fg.hwnd !== front && !first && windows.has(fg.hwnd)) note(`Switched to ${label(fg)}`);
  front = fg?.hwnd ?? 0;
  windows = now;
  // The picture: still, or moving (a video, a download, a page loading).
  const shot = snapshot();
  if (shot && picture) {
    const moved = difference(shot, picture) > 0.01;
    if (moved && !movingSince) movingSince = Date.now();
    if (!moved) movingSince = 0;
  }
  picture = shot;
}

/** Start or stop watching. */
export function watchScreen(on: boolean, ctx: ToolContext, agentBusy: () => boolean, alerts: () => boolean) {
  clearInterval(timer);
  timer = undefined;
  windows = new Map();
  if (!on || !isWindows) return;
  log('info', 'watch', 'Watching the screen');
  tick(ctx, agentBusy, alerts);
  timer = setInterval(() => tick(ctx, agentBusy, alerts), 1000);
}

export const watching = () => !!timer;

/** What is on the screen now and what happened just before, in a few short lines for the model. */
export function screenNow(): string {
  if (!timer) return '';
  const list = [...windows.values()];
  const fg = list.find((w) => w.focused);
  const popups = list.filter((w) => w.dialog).map((w) => `"${cut(w.title, 60)}"`);
  const others = list.filter((w) => !w.focused && !w.dialog && !w.minimized).slice(0, 5).map(app);
  const lines = [
    `In front: ${fg ? label(fg) : 'the desktop'}${fg?.maximized ? ' (full screen)' : ''}.`,
    popups.length ? `Open popup: ${popups.join(', ')}.` : '',
    others.length ? `Also open: ${[...new Set(others)].join(', ')}.` : '',
    movingSince && Date.now() - movingSince > 2500 ? `The picture has been moving for ${Math.round((Date.now() - movingSince) / 1000)} s (a video, animation or loading).` : '',
  ];
  const recent = events.filter((e) => Date.now() - e.at < 10 * 60_000).slice(-6);
  if (recent.length) lines.push(`Just before: ${recent.map((e) => `${e.text} (${ago(e.at)})`).join('; ')}.`);
  return lines.filter(Boolean).join(' ');
}
