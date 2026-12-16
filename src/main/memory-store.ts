/**
 * Long-term memory: facts about the user, standing rules ("always answer in Urdu") and knowledge
 * from documents. Search combines shared words with meaning, so it finds things said differently.
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { isSecret } from '../shared/facts';
import type { MemoryHit, MemoryItem, MemoryList } from '../shared/types';
import { dot, embed } from './embed';
import { clearHistory, searchTurns } from './history';
import { log } from './logger';

interface Item extends MemoryItem { vec?: number[] }
interface Doc { id: string; title: string; source: string; at: string; chunks: { text: string; vec?: number[] }[] }
interface Store { items: Item[]; docs: Doc[] }

const MAX_ITEMS = 2000;
const MAX_CHUNKS = 2500;
const file = () => path.join(app.getPath('userData'), 'memory.json');
let store: Store | null = null;
let notify: () => void = () => {};
export const setMemoryListener = (fn: () => void) => (notify = fn);

const uid = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function load(): Store {
  if (store) return store;
  try {
    store = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch (e: any) {
    // A damaged file is kept aside, never silently overwritten.
    if (e?.code !== 'ENOENT') {
      try {
        fs.renameSync(file(), `${file()}.damaged-${Date.now()}`);
      } catch {}
    }
    store = { items: [], docs: [] };
  }
  return store!;
}

function save() {
  fs.writeFileSync(`${file()}.tmp`, JSON.stringify(store));
  fs.renameSync(`${file()}.tmp`, file());
}

function changed() {
  save();
  notify();
  fillVectors();
}

/** Facts saved by earlier versions lived in the settings file. */
export function importOldMemories(old: { text: string; at: string }[]) {
  const s = load();
  for (const m of old) if (!s.items.some((i) => i.text === m.text)) s.items.push({ id: uid(), text: m.text, kind: 'fact', at: m.at });
  save();
}

let filling = false;
/** Work out meanings in the background; search already works by words meanwhile. */
async function fillVectors() {
  if (filling) return;
  filling = true;
  try {
    for (;;) {
      const s = load();
      const todo: { text: string; vec?: number[] }[] = [...s.items, ...s.docs.flatMap((d) => d.chunks)].filter((x) => !x.vec).slice(0, 8);
      if (!todo.length) break;
      const vecs = await embed(todo.map((t) => t.text));
      todo.forEach((t, i) => (t.vec = vecs[i]));
      save();
    }
  } catch {
    // Word search keeps working; tried again after the next change.
  } finally {
    filling = false;
  }
}
export const warmMemory = () => void fillVectors();

// ---------- Words ----------
const STOP = new Set(
  'a an the is are was were be am do does did has have had i me my mine you your we our user users s of to in on at for and or with about that this it its what when where who which how why tell know remember can could would will should please kya hai he ka ki ke ko se mera meri mere mujhe kab kahan kaun batao yaad'.split(' '),
);
/** Roman Urdu/Hindi and near-synonyms for common memory topics, so questions in either language match. */
const SAME: Record<string, string> = {
  biwi: 'wife', begum: 'wife', shohar: 'husband', beta: 'son', beti: 'daughter', walid: 'father', abbu: 'father', dad: 'father',
  walida: 'mother', ammi: 'mother', mom: 'mother', mum: 'mother', bhai: 'brother', behan: 'sister', dost: 'friend', naam: 'name',
  salgirah: 'birthday', born: 'birthday', shadi: 'anniversary', married: 'anniversary', gari: 'car', gaari: 'car', ghar: 'home',
  house: 'home', live: 'home', kaam: 'work', job: 'work', naukri: 'work', office: 'work', company: 'work', pasand: 'favorite',
  pasandida: 'favorite', favourite: 'favorite', like: 'favorite', love: 'favorite', prefer: 'favorite', rang: 'color', colour: 'color',
  khana: 'food', shehar: 'city', kutta: 'dog', billi: 'cat',
};
const stem = (w: string) => {
  const r = w.replace(/(ing|ies|ied|ed|es|s)$/, (x) => (x === 'ies' || x === 'ied' ? 'y' : ''));
  return r.length > 2 ? r : w;
};
export const wordsOf = (t: string) => [
  ...new Set(
    t
      .toLowerCase()
      .replace(/['’]s\b/g, '')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !STOP.has(w))
      .map((w) => SAME[w] ?? SAME[stem(w)] ?? stem(w)),
  ),
];

interface Entry { text: string; vec?: number[]; hit: MemoryHit; item?: Item }

async function rank(query: string, entries: Entry[], waitMs: number): Promise<{ e: Entry; score: number }[]> {
  const q = wordsOf(query);
  const bags = entries.map((e) => new Set(wordsOf(e.text)));
  const weight = new Map(q.map((w) => [w, Math.log(1 + entries.length / (1 + bags.filter((b) => b.has(w)).length)) + 0.3]));
  const total = [...weight.values()].reduce((a, b) => a + b, 0) || 1;
  let qv: number[] | undefined;
  if (entries.some((e) => e.vec)) {
    const late = new Promise<undefined>((r) => setTimeout(() => r(undefined), waitMs));
    qv = await Promise.race([embed([query]).then((v) => v[0]), late]).catch(() => undefined);
  }
  return entries
    .map((e, i) => {
      const words = q.reduce((s, w) => s + (bags[i].has(w) ? weight.get(w)! : 0), 0) / total;
      const meaning = qv && e.vec ? Math.max(0, dot(qv, e.vec)) : 0;
      return { e, score: qv && e.vec ? Math.max(words * 0.45 + meaning * 0.65, meaning) : words * 0.8 };
    })
    .sort((a, b) => b.score - a.score);
}

const entriesOf = (s: Store): Entry[] => [
  ...s.items.map((i): Entry => ({ text: i.text, vec: i.vec, item: i, hit: { text: i.text, from: i.kind, at: i.at } })),
  ...s.docs.flatMap((d) => d.chunks.map((c): Entry => ({ text: `${d.title}. ${c.text}`, vec: c.vec, hit: { text: c.text, from: 'document', title: d.title, at: d.at } }))),
];

const PAST = /\b(yesterday|last time|earlier|before|previous(ly)?|last (week|night|month)|we (talked|discussed|spoke)|did i (say|tell|ask)|kal|pehle|pichl[aei])\b/i;

/** Everything that matches a question, best first. */
export async function recall(query: string, limit = 8): Promise<MemoryHit[]> {
  const s = load();
  if (!query.trim()) return s.items.slice(-60).reverse().map((i) => ({ text: i.text, from: i.kind, at: i.at }));
  const hits = (await rank(query, entriesOf(s), 6000)).filter((r) => r.score >= 0.22).slice(0, limit).map((r) => r.e.hit);
  return [...hits, ...searchTurns(wordsOf(query), wordsOf, PAST.test(query) ? 6 : 3)];
}

/** The few memories worth putting in front of the model for this one request. */
export async function relevant(query: string): Promise<MemoryHit[]> {
  const s = load();
  const out: MemoryHit[] = [];
  if (s.items.length || s.docs.length) {
    const ranked = (await rank(query, entriesOf(s).filter((e) => e.hit.from !== 'rule'), 1500)).filter((r) => r.score >= 0.24);
    const best = ranked[0]?.score ?? 0;
    let docs = 0;
    for (const r of ranked) {
      if (out.length >= 5 || r.score < best * 0.55) break;
      if (r.e.hit.from === 'document' && ++docs > 3) continue;
      out.push(r.e.hit);
    }
  }
  if (PAST.test(query)) out.push(...searchTurns(wordsOf(query), wordsOf, 2));
  return out;
}

/** People have many friends but one name: only single-valued facts replace each other. */
const MANY = /\b(friend|brother|sister|son|daughter|child|kid|colleague|client|customer|hobby|like|love|hate|allergic|project|uncle|aunt|cousin|speak|play|own|use)/i;
export function subjectOf(t: string): string | null {
  const m = t.toLowerCase().match(/^(.{6,60}?)\s+(is|are|was|lives in|works (?:at|for|as|in))\s/);
  if (!m || !/^the user/.test(m[1]) || MANY.test(m[1].replace(/^the user(['’]s)?/, ''))) return null;
  const verb = /lives|works/.test(m[2]) ? ` ${m[2]}` : '';
  // "The user is a driver" and "The user is a father" are both true, so a bare "the user is" never replaces.
  if (m[1] === 'the user' && !verb) return null;
  return m[1].replace(/favou?rite/, 'favorite').replace(/colou?r/, 'color') + verb;
}

export function remember(text: string, kind: 'fact' | 'rule' = 'fact'): { saved: string; replaced?: string; already?: boolean } {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!clean) throw new Error('Nothing to remember');
  if (isSecret(clean)) throw new Error('I never store passwords, PINs, card numbers or keys. Please keep those in a password manager.');
  const s = load();
  const key = (t: string) => wordsOf(t).sort().join();
  const same = s.items.find((i) => i.kind === kind && key(i.text) === key(clean));
  if (same) {
    same.at = new Date().toISOString();
    changed();
    return { saved: same.text, already: true };
  }
  const subject = kind === 'fact' ? subjectOf(clean) : null;
  const old = subject ? s.items.find((i) => i.kind === 'fact' && subjectOf(i.text) === subject) : undefined;
  if (old) s.items = s.items.filter((i) => i !== old);
  s.items.push({ id: uid(), text: clean, kind, at: new Date().toISOString() });
  if (s.items.length > MAX_ITEMS) s.items.splice(Math.max(0, s.items.findIndex((i) => i.kind === 'fact')), 1);
  changed();
  return { saved: clean, ...(old ? { replaced: old.text } : {}) };
}

/** Deletes exactly one memory or document: the one with this id, or the clear best match. */
export async function forget(idOrText: string): Promise<{ forgot: string } | { not_sure: string[] }> {
  const s = load();
  const keepItems = (gone: Item) => {
    s.items = s.items.filter((i) => i !== gone);
    changed();
    return { forgot: gone.text };
  };
  const item = s.items.find((i) => i.id === idOrText);
  if (item) return keepItems(item);
  const key = idOrText.toLowerCase().trim();
  const doc = s.docs.find((d) => d.id === idOrText || d.title.toLowerCase() === key || d.title.toLowerCase().replace(/\.\w+$/, '') === key);
  if (doc) {
    s.docs = s.docs.filter((d) => d !== doc);
    changed();
    return { forgot: `the document ${doc.title}` };
  }
  const ranked = (await rank(idOrText, entriesOf(s).filter((e) => e.item), 4000)).filter((r) => r.score >= 0.4);
  if (!ranked.length) return { not_sure: [] };
  if (ranked[1] && ranked[0].score - ranked[1].score < 0.08) return { not_sure: ranked.slice(0, 4).map((r) => r.e.text) };
  return keepItems(ranked[0].e.item!);
}

export function forgetEverything() {
  store = { items: [], docs: [] };
  clearHistory();
  changed();
}

// ---------- Documents ----------
/** Splits text into short parts: one subject each is found far more reliably than a long mixture. */
export function chunk(text: string): string[] {
  const paras = text
    .replace(/\r/g, '')
    .split(/\n\s*\n|\n(?=[-*•#\d])/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .flatMap((p) => (p.length > 500 ? p.match(/.{1,400}(?:[.!?۔؟]\s|\s|$)/g) ?? [p] : [p]));
  const out: string[] = [];
  let cur = '';
  for (const p of paras) {
    if (cur.length >= 40) { // only headings and scraps are joined to what follows
      out.push(cur);
      cur = '';
    }
    cur += (cur ? '\n' : '') + p.trim();
  }
  if (cur) out.push(cur);
  return out;
}

export function learnText(title: string, text: string, source = 'told by the user') {
  const chunks = chunk(text);
  if (!chunks.length) throw new Error('There is no readable text in it');
  const s = load();
  s.docs = s.docs.filter((d) => d.title !== title); // learning it again replaces the old version
  const room = MAX_CHUNKS - s.docs.reduce((n, d) => n + d.chunks.length, 0);
  if (room < 5) throw new Error('The knowledge store is full. Delete a document first.');
  s.docs.push({ id: uid(), title, source, at: new Date().toISOString(), chunks: chunks.slice(0, room).map((c) => ({ text: c })) });
  changed();
  log('info', 'memory', `Learned a document in ${chunks.length} parts`);
  return { learned: title, parts: Math.min(chunks.length, room), ...(chunks.length > room ? { note: 'Only the first part fitted.' } : {}) };
}

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&', '&nbsp;': ' ' };
const plain = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/&(lt|gt|quot|apos|amp|nbsp);/g, (x) => ENTITIES[x]);

export async function learnFile(p: string) {
  const st = await fs.promises.stat(p);
  if (!st.isFile()) throw new Error('That is a folder. Give me a file.');
  if (st.size > 40e6) throw new Error('That file is too big (over 40 MB)');
  const ext = path.extname(p).toLowerCase();
  const data = await fs.promises.readFile(p);
  let text: string;
  if (ext === '.pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pages = (await extractText(await getDocumentProxy(new Uint8Array(data)), { mergePages: false })).text;
    text = pages.join('\n\n');
    if (text.replace(/\s/g, '').length < 20) throw new Error('This PDF contains only pictures of pages, so there is no text to read.');
  } else if (ext === '.docx') {
    const { readZipEntry } = await import('./zip-entry');
    text = plain(readZipEntry(data, 'word/document.xml').replace(/<\/w:p>/g, '\n\n').replace(/<\/w:t><w:t[^>]*>/g, ''));
  } else {
    if (data.subarray(0, 4000).includes(0)) throw new Error(`I can't read ${ext || 'this kind of'} files yet. I can learn from PDF, Word (.docx) and text files.`);
    text = data.toString('utf8');
    if (/^\.html?$/.test(ext)) text = plain(text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n\n'));
  }
  return learnText(path.basename(p), text, p);
}

export function listMemory(): MemoryList {
  const s = load();
  return {
    items: s.items.map(({ id, text, kind, at }) => ({ id, text, kind, at })).reverse(),
    docs: s.docs.map((d) => ({ id: d.id, title: d.title, source: d.source, at: d.at, parts: d.chunks.length })).reverse(),
  };
}
