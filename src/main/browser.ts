/**
 * JARVIS's own browser, driven over the Chrome DevTools Protocol (Playwright).
 *
 * Reads the real page (every button, link and field, with labels and values) and acts on exact
 * elements: click, fill whole forms, select, check, scroll, navigate, read, screenshot — fast and
 * precise, no pixel guessing. Uses the installed Chrome/Edge with a dedicated persistent profile
 * (logins you make in it are remembered).
 */
import { dataDir } from './paths';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Dialog, Page } from 'playwright-core';

const CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  path.join(process.env.HOME ?? '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

let ctx: BrowserContext | null = null;
let launching: Promise<BrowserContext> | null = null;
let current: Page | null = null;

export const profileDir = () => process.env.JARVIS_BROWSER_PROFILE || path.join(dataDir(), 'browser-profile');

async function context(): Promise<BrowserContext> {
  if (ctx) return ctx;
  launching ??= (async () => {
    const exe = CANDIDATES.find((p) => p && fs.existsSync(p));
    if (!exe) throw new Error('Chrome, Edge or Brave is not installed (JARVIS drives a Chromium browser)');
    const { chromium } = await import('playwright-core');
    const c = await chromium.launchPersistentContext(profileDir(), {
      executablePath: exe,
      headless: false,
      viewport: null, // use the real window size
      args: ['--start-maximized', '--no-first-run', '--no-default-browser-check'],
    });
    c.on('page', (p) => {
      current = p; // new tabs / window.open popups become the working page
      watchDialogs(p);
    });
    c.pages().forEach(watchDialogs);
    c.on('close', () => {
      ctx = null;
      current = null;
    });
    ctx = c;
    return c;
  })();
  try {
    return await launching;
  } finally {
    launching = null;
  }
}

/** The tab JARVIS is working in (last opened/selected, still open). */
export async function page(): Promise<Page> {
  const c = await context();
  if (current && !current.isClosed()) return current;
  current = c.pages().filter((p) => !p.isClosed()).at(-1) ?? (await c.newPage());
  return current;
}

export const isOpen = () => !!ctx;
export const setCurrent = (p: Page) => (current = p);

// ---------------- JS dialogs (alert / confirm / prompt / beforeunload) ----------------
let dialog: Dialog | null = null;
function watchDialogs(p: Page) {
  p.on('dialog', (d) => {
    dialog = d;
    // Never leave the page frozen forever if nobody answers.
    setTimeout(() => {
      if (dialog === d) {
        d.dismiss().catch(() => {});
        dialog = null;
      }
    }, 120_000);
  });
}
export function pendingDialog() {
  return dialog ? { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() } : null;
}
export async function answerDialog(accept: boolean, text?: string) {
  const d = dialog;
  if (!d) throw new Error('No browser dialog is open');
  dialog = null;
  await (accept ? d.accept(text) : d.dismiss());
  return { answered: d.type(), accepted: accept };
}

export async function closeBrowser() {
  await ctx?.close().catch(() => {});
  ctx = null;
  current = null;
}

export async function settle(p: Page, ms = 4000) {
  await p.waitForLoadState('domcontentloaded', { timeout: ms }).catch(() => {});
  await p.waitForLoadState('networkidle', { timeout: Math.min(ms, 2500) }).catch(() => {});
}

// ---------------- Page snapshot (runs inside the page) ----------------
export interface WebElement {
  id: number;
  tag: string;
  role: string;
  type?: string;
  name: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  options?: string[];
  href?: string;
  inView: boolean;
}

/** Numbers every visible interactive element (data-jarvis-id) and describes it. */
function collect(max: number) {
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=""],[contenteditable=true],' +
    '[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=switch],[role=textbox],[role=searchbox],[onclick],[tabindex]:not([tabindex="-1"])';
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 90);
  const labelOf = (el: HTMLElement): string => {
    const aria = el.getAttribute('aria-label') || '';
    const by = el.getAttribute('aria-labelledby');
    const labelled = by ? by.split(' ').map((i) => document.getElementById(i)?.textContent ?? '').join(' ') : '';
    const lab = (el as HTMLInputElement).labels?.[0]?.textContent ?? '';
    const ph = el.getAttribute('placeholder') || '';
    const txt = el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' ? '' : el.innerText || el.textContent || '';
    const alt = el.getAttribute('title') || el.getAttribute('alt') || (el.querySelector('img') as HTMLImageElement | null)?.alt || '';
    const nm = el.getAttribute('name') || '';
    return clean(aria || labelled || lab || txt || ph || alt || nm);
  };
  document.querySelectorAll('[data-jarvis-id]').forEach((e) => e.removeAttribute('data-jarvis-id'));
  const seen = new Set<Element>();
  const out: any[] = [];
  const vh = innerHeight, vw = innerWidth;
  for (const node of Array.from(document.querySelectorAll<HTMLElement>(SEL))) {
    if (seen.has(node)) continue;
    // Skip elements nested inside an already-listed clickable (e.g. <span> inside <a>).
    if (node.parentElement?.closest('[data-jarvis-id]') && !/INPUT|SELECT|TEXTAREA/.test(node.tagName)) continue;
    const r = node.getBoundingClientRect();
    const st = getComputedStyle(node);
    if (r.width < 2 || r.height < 2 || st.visibility === 'hidden' || st.display === 'none' || +st.opacity === 0) continue;
    seen.add(node);
    const id = out.length + 1;
    node.setAttribute('data-jarvis-id', String(id));
    const tag = node.tagName.toLowerCase();
    const input = node as HTMLInputElement;
    const type = tag === 'input' ? input.type : undefined;
    const e: any = {
      id,
      tag,
      role: node.getAttribute('role') || '',
      type,
      name: labelOf(node),
      inView: r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw,
    };
    if (tag === 'input' || tag === 'textarea') {
      if (type === 'checkbox' || type === 'radio') e.checked = input.checked;
      else if (type === 'password') e.value = input.value ? '••••' : '';
      else e.value = clean(input.value);
    }
    if (tag === 'select') {
      const s = node as HTMLSelectElement;
      e.value = clean(s.selectedOptions[0]?.text);
      e.options = Array.from(s.options).slice(0, 15).map((o) => clean(o.text));
    }
    if (node.getAttribute('aria-checked')) e.checked = node.getAttribute('aria-checked') === 'true';
    if ((node as HTMLButtonElement).disabled || node.getAttribute('aria-disabled') === 'true') e.disabled = true;
    if (tag === 'a') e.href = (node as HTMLAnchorElement).href.slice(0, 120);
    out.push(e);
    if (out.length >= max) break;
  }
  return {
    url: location.href,
    title: document.title,
    scroll: { y: Math.round(scrollY), max: Math.max(0, document.documentElement.scrollHeight - innerHeight) },
    elements: out,
  };
}

export interface Snapshot {
  url: string;
  title: string;
  scroll: { y: number; max: number };
  elements: WebElement[];
}

export async function snapshot(max = 400): Promise<Snapshot> {
  const p = await page();
  return p.evaluate(collect, max);
}

/** Compact, model-friendly listing: in-view elements first. */
export function describe(s: Snapshot, limit = 120, query?: string) {
  let els = s.elements;
  if (query) {
    const q = query.toLowerCase();
    els = els.filter((e) => `${e.name} ${e.value ?? ''} ${e.href ?? ''}`.toLowerCase().includes(q));
  }
  els = [...els.filter((e) => e.inView), ...els.filter((e) => !e.inView)].slice(0, limit);
  const line = (e: WebElement) => {
    const kind = e.type ? `${e.tag}[${e.type}]` : e.role ? `${e.tag}(${e.role})` : e.tag;
    const bits = [`[${e.id}] ${kind}`, e.name ? `"${e.name}"` : ''];
    if (e.value !== undefined && e.value !== '') bits.push(`value="${e.value}"`);
    if (e.checked !== undefined) bits.push(e.checked ? 'checked' : 'unchecked');
    if (e.options) bits.push(`options: ${e.options.join(' | ')}`);
    if (e.disabled) bits.push('disabled');
    if (!e.inView) bits.push('(off-screen)');
    return bits.filter(Boolean).join(' ');
  };
  const pct = s.scroll.max ? Math.round((s.scroll.y / s.scroll.max) * 100) : 100;
  return {
    url: s.url,
    title: s.title,
    scrolled: `${pct}%`,
    total: s.elements.length,
    elements: els.map(line).join('\n') || '(no interactive elements)',
  };
}

export const byId = async (id: number) => {
  const p = await page();
  const loc = p.locator(`[data-jarvis-id="${id}"]`);
  if (!(await loc.count())) throw new Error(`Element [${id}] is gone (the page changed) — call web_snapshot again`);
  return loc.first();
};

/** Readable page text (main content first), for answering questions about the page. */
export async function readText(maxChars: number, selector?: string) {
  const p = await page();
  return p.evaluate(
    ([sel, max]) => {
      const root =
        (sel && document.querySelector(sel as string)) ||
        document.querySelector('main, article, [role=main]') ||
        document.body;
      const text = ((root as HTMLElement).innerText || '').replace(/\n{3,}/g, '\n\n').trim();
      return { title: document.title, url: location.href, truncated: text.length > (max as number), text: text.slice(0, max as number) };
    },
    [selector ?? '', maxChars] as const,
  );
}
