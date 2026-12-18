/**
 * One-step tools that work by visible name: find, act, report what changed. They look in the
 * accessibility tree first (exact), then read the screen's text (OCR), and only then ask a vision
 * model, so most actions need no AI look at the screen at all.
 */
import { log } from '../logger';
import { toNormalized, toPhysical } from '../coords';
import { guard } from '../guard';
import { actOn } from '../native/uia';
import { liveRect, scanElements, setElementText, type Element } from '../native/elements';
import { ocrLines, readScreen } from '../native/ocr';
import { paste, typeOrPaste } from '../native/paste';
import { chord, click, glide, isWindows, sleep } from '../native/win32';
import { isOffline, locate } from '../vision';
import { mappedElement, readyList, screenMap, stillLoading } from '../on-screen';
import { obj, type ToolContext, type ToolDef } from './registry';
import { beforeClick } from './review';
import { resolveTarget } from './ui';
import { ensureAppForeground } from './windows';

const clean = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const ROLES: Record<string, string[]> = {
  button: ['Button', 'SplitButton'], link: ['Hyperlink'], tab: ['TabItem'], menu: ['MenuItem', 'MenuBar'], checkbox: ['CheckBox'],
  field: ['Edit', 'ComboBox'], box: ['Edit', 'ComboBox', 'CheckBox'], input: ['Edit', 'ComboBox'], icon: ['Button', 'Image', 'ListItem'], option: ['RadioButton', 'ListItem', 'MenuItem'],
};
const FIELDS = new Set(['Edit', 'ComboBox', 'Document']);

/** "the Save button" -> words to match ("save") + the kind of control the user means. */
export function parseTarget(target: string) {
  const words = clean(target).split(' ').filter((w) => w && !['the', 'a', 'an', 'on', 'called', 'named'].includes(w));
  const roles = words.flatMap((w) => ROLES[w] ?? []);
  const kept = words.filter((w) => !ROLES[w] && !['bar', 'text'].includes(w));
  return { text: (kept.length ? kept : words).join(' '), roles };
}

/** 0-100: how well a visible name matches the wanted words. */
export function nameScore(want: string, name: string): number {
  const n = clean(name);
  if (!want || !n) return 0;
  if (n === want) return 100;
  const nw = n.split(' '), ww = want.split(' ');
  if (nw.length > 14) return 0; // a paragraph, not a label
  if (n.startsWith(want + ' ')) return 90 - Math.min(12, nw.length - ww.length);
  if (` ${n} `.includes(` ${want} `)) return 80 - Math.min(12, nw.length - ww.length);
  if (want.length >= 4 && nw.some((w) => w.startsWith(want))) return 68;
  const hits = ww.filter((w) => nw.some((x) => x === w || (w.length > 4 && x.startsWith(w)))).length;
  return hits === ww.length ? 66 : (hits / ww.length) * 50;
}

export interface Found { label: string; via: 'accessibility' | 'screen text' | 'vision' | 'screen map'; x: number; y: number; w: number; h: number; el?: Element; others: number }

const REGION: Record<string, string> = { taskbar: 'taskbar', 'start menu': 'taskbar', 'system tray': 'taskbar', desktop: 'desktop' };

/**
 * Right after start the screen-reading helpers are still warming up (and browsers only describe their
 * pages once asked), so a miss then, or after a helper failed, means "look again", not "not there".
 */
let warmedUp = false;
let helperFailed = false;
const failed = (what: string) => (e: any) => {
  helperFailed = true;
  log('warn', 'smart', `${what} failed: ${e?.message ?? e}`);
  return [];
};
export async function findTarget(target: string, opts: { field?: boolean; nth?: number; vision?: boolean } = {}): Promise<Found | null> {
  for (let look = 1; ; look++) {
    helperFailed = false;
    const f = await lookFor(target, opts);
    if (f) warmedUp = true;
    if (!f && look < 14 && !helperFailed && stillLoading()) {
      await sleep(450); // the page or program was opened a moment ago
      continue;
    }
    if (f || look >= 3 || (warmedUp && !helperFailed)) {
      warmedUp = true;
      return f;
    }
    await new Promise((r) => setTimeout(r, 900));
  }
}

const stillThere = async (e: Element) => {
  const r = await actOn(e.i, 'rect').catch(() => null);
  return !!r && r.w > 0 && !r.off;
};

/** The exact name of a button, link or field in the window in front, or null. Fast: no screenshot, no AI. */
export async function onScreen(target: string): Promise<string | null> {
  if (!isWindows) return null;
  const f = await lookFor(target, { accessibleOnly: true }).catch(() => null);
  return f && nameScore(parseTarget(target).text, f.label) >= 78 ? f.label : null;
}

async function lookFor(target: string, opts: { field?: boolean; nth?: number; vision?: boolean; accessibleOnly?: boolean }): Promise<Found | null> {
  const nth = Math.max(1, opts.nth ?? 1);
  const region = Object.keys(REGION).find((r) => target.toLowerCase().includes(r));
  const spoken = region ? target.toLowerCase().replace(region, ' ').replace(/\b(in|on|from|at)\b/g, ' ') : target;
  const { text, roles } = parseTarget(spoken);
  const win = await resolveTarget(clean(target) === 'start' ? 'taskbar' : region ? REGION[region] : 'foreground').catch(() => null);

  for (const fresh of win ? [false, true] : []) {
    const els = fresh ? await scanElements(win!.hwnd, 900, true).catch(failed('Reading the window') as unknown as () => Element[]) : nth === 1 && win!.hwnd ? await readyList(win!.hwnd, win!.title) : null;
    if (!els) continue;
    const ranked = els
      .filter((e) => e.en && e.w > 2 && e.h > 2)
      .map((e) => {
        let s = nameScore(text, e.n);
        if (opts.field) s = FIELDS.has(e.t) ? (s || (!text ? 60 : 0)) + 20 : 0;
        else if (s) s += (roles.includes(e.t) ? 8 : 0) + (e.t === 'Text' || e.t === 'Image' || e.t === 'Pane' ? -6 : 0);
        return { e, s };
      })
      .filter((r) => r.s >= 62)
      .sort((a, b) => b.s - a.s);
    let best = ranked;
    if (opts.field && !best.length) {
      // Unnamed inputs are common: one field on screen, or the focused one, is clearly what was meant.
      const fields = els.filter((e) => FIELDS.has(e.t) && e.en);
      const pick = fields.find((e) => e.f) ?? (fields.length === 1 ? fields[0] : undefined);
      if (pick) best = [{ e: pick, s: 62 }];
    }
    const top = best.filter((r) => r.s >= (best[0]?.s ?? 0) - 3);
    const hit = (nth > 1 ? best : top)[nth - 1];
    // The list read ahead of time is good enough for a clear match that is still there.
    if (!fresh && !(hit && hit.s >= 88 && (await stillThere(hit.e)))) continue;
    if (hit) return { label: hit.e.n || hit.e.t, via: 'accessibility', x: hit.e.x, y: hit.e.y, w: hit.e.w, h: hit.e.h, el: hit.e, others: Math.max(0, top.length - 1) };
  }

  if (opts.accessibleOnly) return null;
  if (isWindows && text && !opts.field) {
    const size = text.split(' ').length;
    const hits: { s: number; label: string; x: number; y: number; w: number; h: number }[] = [];
    for (const l of ocrLines(await readScreen().catch(() => []))) {
      for (let i = 0; i + size <= l.words.length; i++) {
        const span = l.words.slice(i, i + size);
        const label = span.map((w) => w.text).join(' ');
        if (clean(label) !== text) continue;
        const x = Math.min(...span.map((w) => w.x)), y = Math.min(...span.map((w) => w.y));
        // A short line holding just this text is a button or link; inside a sentence it's prose.
        hits.push({ s: 100 - Math.min(40, (l.words.length - size) * 5), label, x, y, w: Math.max(...span.map((w) => w.x + w.w)) - x, h: Math.max(...span.map((w) => w.y + w.h)) - y });
      }
    }
    hits.sort((a, b) => b.s - a.s || a.y - b.y);
    const hit = hits[nth - 1];
    if (hit) return { ...hit, via: 'screen text', others: hits.length - 1 };
  }

  // Small local models guess positions badly, and a wrong click is worse than an honest "not found".
  if (opts.vision === false || isOffline()) return null;
  const r = await locate(target).catch(() => null);
  if (!r?.found || !r.box) return null;
  const a = toPhysical(r.box.x, r.box.y), b = toPhysical(r.box.x + r.box.width, r.box.y + r.box.height);
  return { label: r.label || target, via: 'vision', x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, others: 0 };
}

const gridBox = (f: { x: number; y: number; w: number; h: number }) => {
  const a = toNormalized(f.x, f.y), b = toNormalized(f.x + f.w, f.y + f.h);
  return { x: a.x, y: a.y, width: Math.max(1, b.x - a.x), height: Math.max(1, b.y - a.y) };
};

async function clickFound(ctx: ToolContext, f: Found, button: 'left' | 'right', clicks: number) {
  const at = f.el ? await liveRect(f.el) : f;
  const px = at.x + at.w / 2, py = at.y + at.h / 2;
  ctx.emit('fx', { type: 'aim', ...toNormalized(px, py), label: f.label });
  await ctx.passthrough(async () => {
    await glide(px, py);
    await beforeClick(ctx, f.label);
    ctx.emit('fx', { type: 'click', ...toNormalized(px, py), button, label: f.label });
    await click(button, clicks);
  });
}

const notFound = (t: string) => new Error(`"${t}" is not visible. Use read_screen to see what is there, scroll, or open the right window.`);
const NTH = { type: 'integer', minimum: 1, default: 1, description: 'Which match, when several have the same name' } as const;

/** After a click: the fresh numbered list, so a menu that just opened can be clicked by number next. */
async function nowOnScreen(): Promise<string> {
  await sleep(350);
  return screenMap(32, true).catch(() => '');
}

/** A numbered item from the screen map: no search, the mouse goes straight to where it was seen. */
async function fromMap(n: number): Promise<Found> {
  const e = await mappedElement(n);
  if (!e) throw new Error(`Number ${n} is not on the current screen list (the window changed). Use the name instead.`);
  return { label: e.n || e.t, via: 'screen map', x: e.x, y: e.y, w: e.w, h: e.h, others: 0 };
}

export const smartTools: ToolDef[] = [
  {
    name: 'click_number',
    description: 'Click an item by its [number] from the list of what is on screen: the mouse goes straight there, no searching.',
    parameters: obj({ number: { type: 'integer', minimum: 1 }, action: { type: 'string', enum: ['click', 'double_click', 'right_click'], default: 'click' } }, ['number']),
    async run({ number, action }, ctx) {
      const f = await fromMap(Number(number));
      await clickFound(ctx, f, action === 'right_click' ? 'right' : 'left', action === 'double_click' ? 2 : 1);
      return { clicked: f.label, found_by: f.via, now_on_screen: await nowOnScreen() };
    },
  },
  {
    name: 'type_number',
    description: 'Click an input box by its [number] from the screen list and type into it like a person. submit=true presses Enter.',
    parameters: obj({ number: { type: 'integer', minimum: 1 }, text: { type: 'string' }, submit: { type: 'boolean', default: false } }, ['number', 'text']),
    async run({ number, text, submit }, ctx) {
      const f = await fromMap(Number(number));
      await clickFound(ctx, f, 'left', 1);
      await sleep(100);
      await chord('ctrl+a'); // replace what was in the box, as a person would
      ctx.emit('fx', { type: 'type', text });
      const how = await typeOrPaste(String(text));
      if (submit) {
        await sleep(60);
        await chord('enter');
      }
      return { field: f.label, how, submitted: !!submit };
    },
  },
  {
    name: 'click_text',
    description:
      'FASTEST way to click: give the visible name of a button, link, tab, menu or any text ("Save", "Sign in", "File menu", "Chrome in the taskbar") and it is found and clicked in one step. ' +
      'Works in desktop apps and web pages. Reports whether the screen changed.',
    parameters: obj({ target: { type: 'string' }, action: { type: 'string', enum: ['click', 'double_click', 'right_click'], default: 'click' }, nth: NTH }, ['target']),
    timeoutMs: 120000,
    async run({ target, action, nth }, ctx) {
      const f = await findTarget(target, { nth });
      if (!f) throw notFound(target);
      await clickFound(ctx, f, action === 'right_click' ? 'right' : 'left', action === 'double_click' ? 2 : 1);
      return { clicked: f.label, found_by: f.via, now_on_screen: await nowOnScreen(), ...(f.others ? { same_name: f.others, hint: 'use nth for another match' } : {}) };
    },
  },
  {
    name: 'type_into',
    description: 'Put text into an input box by its visible name ("Search", "Email", "File name") in one step. submit=true presses Enter.',
    parameters: obj({ field: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean', default: false } }, ['field', 'text']),
    timeoutMs: 120000,
    async run({ field, text, submit }, ctx) {
      const f = (await findTarget(field, { field: true, vision: false })) ?? (await findTarget(field));
      if (!f) throw notFound(field);
      let via = 'paste';
      if (f.el && FIELDS.has(f.el.t)) via = await setElementText(f.el, text, ctx.passthrough);
      else {
        await clickFound(ctx, f, 'left', 1);
        await sleep(120);
        via = await typeOrPaste(text);
      }
      ctx.emit('fx', { type: 'type', text });
      if (submit) {
        await sleep(60);
        guard.check();
        await ensureAppForeground();
        await chord('enter');
      }
      return { field: f.label, via, submitted: submit };
    },
  },
  {
    name: 'read_screen',
    description: 'Quick text view of the active window: its buttons, fields (with current values) and visible text. Much faster than a screenshot.',
    parameters: obj({ target: { type: 'string', default: 'foreground', description: '"foreground", "taskbar", "desktop" or a window name' } }),
    timeoutMs: 40000,
    async run({ target }) {
      const win = await resolveTarget(target);
      const els = await scanElements(win.hwnd, 500, false);
      const seen = new Set<string>();
      const controls: string[] = [];
      for (const e of [...els].sort((a, b) => a.y - b.y || a.x - b.x)) {
        if (!e.n && !FIELDS.has(e.t)) continue;
        const v = (e as any).v as string | undefined;
        const line = `${e.t} "${e.n}"${v ? ` = "${v.slice(0, 80)}"` : ''}${e.en ? '' : ' (disabled)'}`;
        if (!seen.has(line)) seen.add(line), controls.push(line);
      }
      const text = isWindows ? ocrLines(await readScreen().catch(() => [])).map((l) => l.text).filter((t) => t.length > 2).join('\n') : '';
      return { window: win.title, controls: controls.slice(0, 80).join('\n') || '(none listed)', visible_text: text.slice(0, 4000) };
    },
  },
  {
    name: 'guide_user',
    description:
      'Teach the user where something is: draws a circle (or arrow/box) around a button, menu or text on their real screen with a short hint, without clicking. ' +
      'Use for "where is...", "show me how", tutorials. Call it once per step, then wait for the user.',
    parameters: obj(
      {
        target: { type: 'string', description: 'Visible name of the thing to point out' },
        hint: { type: 'string', description: 'Short text shown next to it' },
        shape: { type: 'string', enum: ['circle', 'arrow', 'box', 'highlight'], default: 'circle' },
        step: { type: 'integer', minimum: 1, description: 'Step number to show' },
        seconds: { type: 'number', minimum: 2, maximum: 120, default: 12 },
      },
      ['target'],
    ),
    timeoutMs: 120000,
    async run({ target, hint, shape, step, seconds }, ctx) {
      const f = await findTarget(target);
      if (!f) throw notFound(target);
      const box = gridBox(f);
      ctx.emit('fx', { type: 'draw', shape, ...box, text: hint ?? f.label, step, seconds });
      return { shown: f.label, at: box };
    },
  },
];
