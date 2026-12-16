/**
 * Natural offline voices: Piper neural voices run inside JARVIS by sherpa-onnx, several times
 * faster than real time on a laptop. Each is downloaded once. Until then Windows' own voice speaks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { VoiceLang } from '../shared/types';
import { sherpa } from './engine';
import { log } from './logger';
import { dataDir } from './paths';

const PIPER = 'https://huggingface.co/rhasspy/piper-voices/resolve/58a8b9408e89ae616f72cdef2df05ebce43aa58d/';
const PRONUNCIATION = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/espeak-ng-data.tar.bz2';
/** Chosen for speed, sound and a licence without a "non-commercial" limit (credits: README). */
const VOICES: Record<string, string> = {
  'en-male': 'en/en_GB/northern_english_male/medium/en_GB-northern_english_male-medium',
  'en-female': 'en/en_GB/jenny_dioco/medium/en_GB-jenny_dioco-medium',
  'ur-male': 'ur/ur_PK/fasih/medium/ur_PK-fasih-medium',
  'ur-female': 'ur/ur_PK/aegis_female/medium/ur_PK-aegis_female-medium',
};
type Gender = 'male' | 'female';

const home = () => path.join(dataDir(), 'voices');

/** Download to a temporary name first, so a broken download is never mistaken for a finished one. */
export async function download(url: string, to: string, onPct: (pct: number) => void = () => {}) {
  if (fs.existsSync(to)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const r = await fetch(url, { signal: AbortSignal.timeout(20 * 60_000) });
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);
  const total = Number(r.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(`${to}.part`);
  let got = 0;
  try {
    for await (const c of r.body as any) {
      got += c.length;
      if (!out.write(c)) await new Promise((ok) => out.once('drain', () => ok(0)));
      if (total) onPct((got / total) * 100);
    }
  } finally {
    await new Promise((ok) => out.end(() => ok(0)));
  }
  if (total && got < total) throw new Error('The download was cut off. It will be tried again.');
  fs.renameSync(`${to}.part`, to);
}

let unpacking: Promise<string> | null = null;
/** Pronunciation rules for every language, shared by all voices. */
function pronunciation(): Promise<string> {
  unpacking ??= unpackPronunciation();
  unpacking.catch(() => (unpacking = null));
  return unpacking;
}

async function unpackPronunciation(): Promise<string> {
  const dir = path.join(home(), 'espeak-ng-data');
  if (fs.existsSync(path.join(dir, 'phontab'))) return dir;
  const packed = path.join(home(), 'espeak-ng-data.tar.bz2');
  await download(PRONUNCIATION, packed);
  const unbzip2 = (await import('unbzip2-stream')).default;
  const parts: Buffer[] = [];
  for await (const c of fs.createReadStream(packed).pipe(unbzip2()).pipe(new PassThrough())) parts.push(c as Buffer);
  const tar = Buffer.concat(parts);
  const tmp = path.join(home(), 'unpacking');
  fs.rmSync(tmp, { recursive: true, force: true });
  for (let p = 0; p + 512 <= tar.length && tar[p]; ) {
    const text = (from: number, len: number) => tar.toString('utf8', p + from, p + from + len).split('\0')[0].trim();
    const size = parseInt(text(124, 12) || '0', 8), type = tar[p + 156];
    const to = path.join(tmp, path.normalize(text(0, 100)));
    if ((type === 48 || type === 0) && to.startsWith(tmp + path.sep)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, tar.subarray(p + 512, p + 512 + size));
    }
    p += 512 + Math.ceil(size / 512) * 512;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(path.join(tmp, 'espeak-ng-data'), dir);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(packed, { force: true });
  return dir;
}

// The engine wants a few labels inside the model file. An ONNX file is a list of tagged records, so
// they can simply be added at the end (tag 0x72 = metadata, holding a key and a value).
const varint = (n: number) => {
  const b: number[] = [];
  for (; n > 127; n >>>= 7) b.push((n & 127) | 128);
  return Buffer.from([...b, n]);
};
const record = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), varint(body.length), body]);
export const label = (k: string, v: string) => record(0x72, Buffer.concat([record(0x0a, Buffer.from(k)), record(0x12, Buffer.from(v))]));

async function files(id: string, onPct: (pct: number) => void) {
  const dir = path.join(home(), id);
  const model = path.join(dir, 'model.onnx'), tokens = path.join(dir, 'tokens.txt');
  if (!fs.existsSync(tokens)) {
    const raw = path.join(dir, 'voice.onnx'), info = path.join(dir, 'voice.json');
    await download(`${PIPER}${VOICES[id]}.onnx.json`, info);
    await download(`${PIPER}${VOICES[id]}.onnx`, raw, onPct);
    const j = JSON.parse(fs.readFileSync(info, 'utf8'));
    const labels = { model_type: 'vits', comment: 'piper', language: id.slice(0, 2), voice: j.espeak.voice, version: '1', has_espeak: '1', n_speakers: String(j.num_speakers), sample_rate: String(j.audio.sample_rate) };
    fs.writeFileSync(model, Buffer.concat([fs.readFileSync(raw), ...Object.entries(labels).map(([k, v]) => label(k, v))]));
    const symbols = Object.entries(j.phoneme_id_map as Record<string, number[]>).filter(([s]) => [...s].length === 1);
    fs.writeFileSync(tokens, symbols.map(([s, i]) => `${s} ${i[0]}\n`).join(''));
    fs.rmSync(raw);
  }
  return { model, tokens, dataDir: await pronunciation() };
}

const ready = new Map<string, any>();
const loading = new Map<string, Promise<any>>();
const failedAt = new Map<string, number>();

/** Get a voice ready to speak, downloading it the first time. */
export function prepareVoice(lang: VoiceLang, gender: Gender, onPct: (pct: number) => void = () => {}): Promise<any> {
  const id = `${lang}-${gender}`;
  if (ready.has(id)) return Promise.resolve(ready.get(id));
  let p = loading.get(id);
  if (!p) {
    p = (async () => {
      const f = await files(id, onPct);
      const { OfflineTts } = await sherpa();
      const tts = await OfflineTts.createAsync({ model: { vits: f, numThreads: 2, provider: 'cpu' }, maxNumSentences: 1 });
      // English and Urdu of one gender are enough; a changed gender frees the old pair's memory.
      for (const k of [...ready.keys()]) if (!k.endsWith(`-${gender}`)) ready.delete(k);
      ready.set(id, tts);
      log('info', 'voice', `Voice ${id} is ready`);
      return tts;
    })();
    loading.set(id, p);
    p.catch((e) => {
      failedAt.set(id, Date.now());
      log('warn', 'voice', `Natural voice ${id} is not available: ${e?.message ?? e}`);
    }).finally(() => loading.delete(id));
  }
  return p;
}

let queue: Promise<unknown> = Promise.resolve();
/** Turns one sentence into sound. null = this voice isn't ready yet (it is being fetched). */
export async function speak(text: string, lang: VoiceLang, gender: Gender, rate: number, onPct?: (pct: number) => void) {
  const id = `${lang}-${gender}`;
  const tts = ready.get(id);
  if (!tts) {
    if (Date.now() - (failedAt.get(id) ?? 0) > 120_000) prepareVoice(lang, gender, onPct).catch(() => {});
    return null;
  }
  const job = queue.then(() => tts.generateAsync({ text: text.slice(0, 600), sid: 0, speed: rate / 1.08, enableExternalBuffer: false }));
  queue = job.catch(() => {});
  const a = await job;
  return { samples: a.samples as Float32Array, rate: a.sampleRate as number };
}
