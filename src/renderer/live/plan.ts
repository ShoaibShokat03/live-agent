/**
 * Requests with several parts ("open Notepad and type hello"), worked out without a model: each part
 * must be a plain, certain command. Also remembers tasks the model solved, to repeat them at once.
 */
import { hud } from '../bridge';
import { isSecret } from '../../shared/facts';
import { ownCommand } from './own';
import { quickCommand, SITES, type Quick } from './quick';
import { siteUrl } from './local-tools';

export type Call = { name: string; args: Record<string, unknown> };
export interface Plan {
  steps: Call[];
  /** false: only the first steps are certain; the model has to do the rest. */
  complete: boolean;
  say?: Quick['say'];
  /** A remembered task, by its key. */
  routine?: string;
}

const JOIN = /\s*[,;،]\s*(?:(?:and then|and|then|aur phir|aur|phir|اور پھر|اور|پھر)\s+)?|\s+(?:and then|and|then|after that|aur phir|aur|phir|uske baad|us ke baad)\s+|\s+(?:اور پھر|اس کے بعد|اور|پھر)\s+|[.!۔]\s+/i;
export const partsOf = (text: string) => text.trim().replace(/[.!?۔\s]+$/, '').split(JOIN).map((s) => s.trim()).filter(Boolean);

/** Commands that are safe to string together without a model checking in between. */
const CERTAIN = new Set(['open_app', 'open_url', 'media_control', 'press_keys', 'mouse_scroll', 'window_control', 'switch_device', 'set_timer', 'click_text', 'type_into', 'type_text']);
/** "type a letter to my boss" asks for writing, not for those words. */
const TO_COMPOSE = /^(?:an?|the|my|your|his|her|our|this|that|some|something|about|it)\b/i;
const unquote = (s: string) => s.replace(/^["'“”]|["'“”]$/g, '').trim();

interface Before { verb: '' | 'open' | 'close'; site: string; browser: boolean; opened: boolean }

async function part(raw: string, before: Before, whole: boolean): Promise<{ call: Call; then?: Call; say?: Quick['say']; instead?: boolean } | null> {
  const s = raw.replace(/^(?:please|kindly|now|also|jarvis|friday)\s+/i, '').replace(/\s+(?:please|for me|now)$/i, '').trim();
  let m = s.match(/^in (?:the )?(.+?) (?:box|field|bar) (?:type|write|enter|put) (.+)$/i);
  if (m) return { call: { name: 'type_into', args: { field: m[1], text: unquote(m[2]) } }, say: `Typed it into ${m[1]}.` };
  m = s.match(/^(?:type|write|enter|put) (.+?) (?:in|into|in to) (?:the )?(.+?) (?:box|field|bar)$/i);
  if (m && !TO_COMPOSE.test(m[1])) return { call: { name: 'type_into', args: { field: m[2], text: unquote(m[1]) } }, say: `Typed it into ${m[2]}.` };
  m = s.match(/^type (.+)$/i);
  if (m) return TO_COMPOSE.test(m[1]) || /\b(?:in|into)\b/i.test(m[1]) ? null : { call: { name: 'type_text', args: { text: unquote(m[1]) } }, say: 'Typed it.' };

  const sites = Object.keys(SITES).filter((k) => k.length > 1).join('|');
  m = s.match(new RegExp(`^search (?:on |in )?(${sites}) for (.+)$`, 'i'));
  let site = m?.[1] ?? '', words = m?.[2] ?? '';
  if (!m && (m = s.match(new RegExp(`^(?:search|look up|find)(?: for)? (.+) (?:on|in) (${sites})$`, 'i')))) [, words, site] = m;
  if (!m && (m = s.match(/^google (?!chrome)(.+)$/i))) (words = m[1]), (site = 'google');
  if (!m && (before.site || before.browser) && (m = s.match(/^(?:search|look up)(?: for)? (.+)$/i))) (words = m[1]), (site = before.site || 'google');
  if (words && !/^(?:it|this|that|them)$/i.test(words)) {
    // The results page replaces the site's front page, so don't open both.
    return { call: { name: 'open_url', args: { url: siteUrl(site, unquote(words)) } }, say: `Here are the results for ${words}.`, instead: site.toLowerCase() === before.site };
  }

  // "open file explorer and go to downloads": the folder itself.
  m = s.match(/^(?:open )?(?:(?:the )?file explorer|explorer|files|this pc|my computer)? ?(?:and |then )?(?:go to|open|show(?: me)?) (?:the |my )?(downloads|documents|desktop|pictures|music|videos)(?: folder)?$/i);
  if (m) return { call: { name: 'open_app', args: { name: `${m[1].toLowerCase()}/` } }, say: `Opened your ${m[1].toLowerCase()} folder.` };

  // "open the display settings": the Settings page itself.
  m = s.match(/^(?:open|show|go to) (?:the |my )?((?:display|sound|bluetooth|wi-?fi|network|battery|power|notifications?|privacy|update|windows update|mouse|keyboard|date and time|language|background|wallpaper|themes|colou?rs|storage|night light|printers|taskbar|lock screen|apps|default apps) settings)$/i);
  if (m) return { call: { name: 'open_app', args: { name: m[1] } }, say: `Opened ${m[1]}.` };

  // "open a new tab and go to wikipedia.org": the address bar of the new tab.
  m = s.match(/^(?:open )?(?:a )?new tab (?:and|then|and then) (?:go to|open|visit) ((?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+\S*)$/i);
  if (m) return { call: { name: 'press_keys', args: { keys: 'ctrl+t' } }, then: { name: 'type_text', args: { text: m[1], press_enter: true } }, say: `Opened ${m[1]} in a new tab.` };

  // "find price on this page": the browser's own find box.
  m = s.match(/^(?:find|search for|look for|dhoondo) (.+?) (?:on|in) (?:this|the) (?:page|website|site|document)$|^(.+?) (?:page|is page) (?:par|pe|mein) (?:dhoondo|talash karo)$/i);
  if (m) return { call: { name: 'press_keys', args: { keys: 'ctrl+f' } }, then: { name: 'type_text', args: { text: unquote(m[1] ?? m[2]) } }, say: `Looking for ${m[1] ?? m[2]}.` };

  m = s.match(/^(?:press|hit) (?:the )?((?:(?:ctrl|control|alt|shift|win|windows)[ +]+)*(?:[a-z0-9]|f\d{1,2}|enter|escape|esc|tab|delete|backspace|space|home|end))(?: key)?$/i);
  if (m) return { call: { name: 'press_keys', args: { keys: m[1].toLowerCase().replace(/control/g, 'ctrl').replace(/windows/g, 'win').replace(/[ +]+/g, '+') } }, say: 'Done.' };

  m = s.match(/^(?:double[ -]?)?(?:click|tap)(?: on)?(?: the)? (.+)$/i) ?? s.match(/^(?:press|select) (?:the )?(.+? (?:button|tab|link))$/i) ?? s.match(/^(.+?) (?:par|pe|ko) click (?:karo|kar do|karen)$/i);
  if (m && m[1].split(' ').length <= 6 && !/^(?:it|this|that|here|there|first|second|last)\b/i.test(m[1])) {
    const double = /^double/i.test(s);
    // As a lone command it has to be there already; after "open ..." the page may still be loading.
    const label = before.opened ? m[1] : await hud.onScreen(m[1]).catch(() => null);
    return label || !whole ? { call: { name: 'click_text', args: { target: m[1], ...(double ? { action: 'double_click' } : {}) } }, say: (r) => `Clicked ${r?.clicked ?? m![1]}.` } : null;
  }

  let q = await quickCommand(s);
  if (!q?.call && before.verb && s.split(' ').length <= 3) q = await quickCommand(`${before.verb} ${s}`); // "open Word and Excel"
  return q?.call && CERTAIN.has(q.call.name) ? { call: q.call, say: q.say } : null;
}

/** The steps of a request, or null when its first part already needs the model. */
/** "calculate 12 times 7", "add 250 and 175" -> 12*7 and its answer. */
export function calcOf(text: string): { expr: string; result: number; said: string } | null {
  const t = text.toLowerCase().replace(/,/g, '');
  const n = '(\\d+(?:\\.\\d+)?)';
  const forms: [RegExp, string, (a: number, b: number) => number, string][] = [
    [new RegExp(`${n}\\s*(?:times|x|\\*|×|multiplied by|into)\\s*${n}`), '*', (a, b) => a * b, 'times'],
    [new RegExp(`multiply ${n} (?:by|and|with) ${n}`), '*', (a, b) => a * b, 'times'],
    [new RegExp(`${n}\\s*(?:plus|\\+)\\s*${n}`), '+', (a, b) => a + b, 'plus'],
    [new RegExp(`add ${n} (?:and|to|plus) ${n}`), '+', (a, b) => a + b, 'plus'],
    [new RegExp(`${n}\\s*(?:minus|-|−)\\s*${n}`), '-', (a, b) => a - b, 'minus'],
    [new RegExp(`subtract ${n} from ${n}`), '-', (a, b) => a - b, 'minus'],
    [new RegExp(`${n}\\s*(?:divided by|/|÷|over)\\s*${n}`), '/', (a, b) => a / b, 'divided by'],
    [new RegExp(`divide ${n} by ${n}`), '/', (a, b) => a / b, 'divided by'],
  ];
  for (const [re, op, f, word] of forms) {
    const m = t.match(re);
    if (!m) continue;
    let [a, b] = [Number(m[1]), Number(m[2])];
    if (/subtract/.test(re.source)) [a, b] = [b, a];
    const result = Math.round(f(a, b) * 1e6) / 1e6;
    if (!Number.isFinite(result)) return null;
    return { expr: `${a}${op}${b}`, result, said: `${a} ${word} ${b}` };
  }
  return null;
}

export async function planFor(text: string): Promise<Plan | null> {
  if (text.length > 300 || /\?\s*$/.test(text) || ownCommand(text)) return null;
  const whole = text.trim().replace(/[.!۔\s]+$/, '');
  // "open file explorer and go to the downloads folder": the folder itself, in one step.
  let w = whole.match(/^(?:please )?(?:open )?(?:the )?(?:file explorer|explorer|files|this pc|my computer)(?:,| and| then)+ (?:go to|open|show(?: me)?) (?:the |my )?(downloads|documents|desktop|pictures|music|videos)(?: folder)?$/i);
  if (w) return { steps: [{ name: 'open_app', args: { name: `${w[1].toLowerCase()}/` } }], complete: true, say: `Opened your ${w[1].toLowerCase()} folder.` };
  // A sum in Calculator: press its keys in the app, so the answer shows there.
  const sum = /calculator/i.test(whole) ? calcOf(whole) : null;
  if (sum) {
    const keys = [...sum.expr].map((c) => ({ '*': 'shift+8', '+': 'shift+=', '-': '-', '/': '/', '.': '.' })[c] ?? c);
    return {
      steps: [/\bopen\b/i.test(whole) ? { name: 'open_app', args: { name: 'calculator' } } : { name: 'window_control', args: { target: 'Calculator', action: 'focus' } }, { name: 'press_keys', args: { keys: 'escape' } }, ...keys.map((k) => ({ name: 'press_keys', args: { keys: k } })), { name: 'press_keys', args: { keys: 'enter' } }],
      complete: true,
      say: `${sum.said} is ${sum.result}.`,
    };
  }
  const parts = partsOf(text);
  if (!parts.length || parts.length > 8) return null;
  const steps: Call[] = [];
  const before: Before = { verb: '', site: '', browser: false, opened: false };
  let say: Quick['say'];
  for (const p of parts) {
    const r = await part(p, before, parts.length === 1);
    if (!r) {
      // Only opening programs is safe to do before the rest is understood.
      const sure = steps.findIndex((c) => c.name !== 'open_app');
      const head = sure < 0 ? steps : steps.slice(0, sure);
      return head.length ? { steps: head, complete: false } : null;
    }
    if (r.instead) steps.pop();
    steps.push(r.call);
    if (r.then) steps.push(r.then);
    say = r.say;
    const url = r.call.name === 'open_url' ? String(r.call.args.url) : '';
    before.verb = /^open_/.test(r.call.name) ? 'open' : r.call.name === 'window_control' ? 'close' : '';
    before.site = url ? Object.keys(SITES).find((k) => SITES[k] === url) ?? '' : '';
    before.browser = !!url || /chrome|edge|firefox|brave|browser/i.test(String(r.call.args.name ?? ''));
    before.opened ||= /^open_/.test(r.call.name);
  }
  return { steps, complete: true, say: steps.length === 1 ? say : 'Done.' };
}

// ---------- tasks that worked before ----------
interface Routine { said: string; steps: Call[]; at: number; used: number }
const STORE = 'routines';
const MAX = 80;
const REPLAY = new Set(['open_app', 'open_url', 'click_text', 'type_into', 'type_text', 'press_keys', 'mouse_scroll', 'window_control', 'media_control', 'switch_device']);
/** Means something else next time. */
const POINTS = /\b(?:this|that|it|these|those|here|there|again|same|last|latest|today|yesterday|tomorrow|yeh|ye|isko|usko|aaj|kal)\b|یہ|اس|وہ|آج|کل/i;
const NO = /^(?:no|nope|wrong|not (?:that|this|it)|that(?:'s| is| was) (?:wrong|not)|undo|nahi|nahin|galat|نہیں|غلط)\b|^(?:نہیں|غلط)/i;

const keyOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\b(?:please|plz|kindly|jarvis|friday|can you|could you|would you|for me|now|zara)\b/g, ' ').replace(/\s+/g, ' ').trim();

export const routines = {
  all(): Record<string, Routine> {
    try {
      return JSON.parse(localStorage.getItem(STORE) ?? '{}');
    } catch {
      return {};
    }
  },
  save(all: Record<string, Routine>) {
    const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX);
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(keep)));
  },
  find(text: string): Plan | null {
    const key = keyOf(text), r = this.all()[key];
    return r ? { steps: r.steps, complete: true, say: 'Done.', routine: key } : null;
  },
  /** Keep a task the model finished without one failed step. */
  learn(text: string, steps: Call[]): string | null {
    const key = keyOf(text);
    if (!key || key.length > 140 || !steps.length || steps.length > 10 || POINTS.test(text) || /\?\s*$/.test(text) || isSecret(text)) return null;
    for (const s of steps) {
      if (!REPLAY.has(s.name)) return null;
      // Text the model wrote itself belongs to that one time; text the user dictated can be repeated.
      if (typeof s.args.text === 'string' && !key.includes(keyOf(s.args.text))) return null;
      if (isSecret(JSON.stringify(s.args))) return null;
    }
    const all = this.all();
    all[key] = { said: text.slice(0, 200), steps, at: Date.now(), used: 0 };
    this.save(all);
    return key;
  },
  used(key: string) {
    const all = this.all();
    if (!all[key]) return;
    all[key].used++;
    all[key].at = Date.now();
    this.save(all);
  },
  drop(key: string) {
    const all = this.all();
    delete all[key];
    this.save(all);
  },
  clear: () => localStorage.removeItem(STORE),
  saysNo: (text: string) => NO.test(text.trim()),
};
