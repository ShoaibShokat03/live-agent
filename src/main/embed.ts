/**
 * Meaning-based search, fully on this PC: a 118 MB sentence model for 50 languages (downloaded once) turns text into
 * vectors, so "how old am I" finds "I was born on 4 May", and an Urdu question finds an English note. Optional: without it,
 * memory still works by matching words.
 */
import path from 'node:path';
import { log } from './logger';
import { dataDir } from './paths';

const MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
let loading: Promise<any> | null = null;
let failedAt = 0;

function load() {
  if (failedAt && Date.now() - failedAt < 5 * 60_000) return Promise.reject(new Error('not available'));
  loading ??= (async () => {
    const t = await import('@huggingface/transformers');
    t.env.cacheDir = path.join(dataDir(), 'models');
    return t.pipeline('feature-extraction', MODEL, { dtype: 'q8' });
  })();
  loading.catch((e) => {
    loading = null;
    failedAt = Date.now();
    log('warn', 'memory', `Meaning search unavailable, using word search: ${e?.message ?? e}`);
  });
  return loading;
}

/** People ask about "my car", so facts are compared in those words, not as "the user's car". */
const asAsked = (s: string) =>
  s
    .replace(/\bthe user's\b/gi, 'my')
    .replace(/\bthe user (is|was|has)\b/gi, (_, v: string) => `I ${{ is: 'am', was: 'was', has: 'have' }[v.toLowerCase()]}`)
    .replace(/\bthe user (\w+?)s\b/gi, 'I $1')
    .replace(/\bthe user\b/gi, 'I');

export async function embed(texts: string[]): Promise<number[][]> {
  const run = await load();
  const out = await run(texts.map((t) => asAsked(t).slice(0, 1200)), { pooling: 'mean', normalize: true });
  return (out.tolist() as number[][]).map((v) => v.map((x) => Math.round(x * 1e4) / 1e4));
}

export const dot = (a: number[], b: number[]) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
