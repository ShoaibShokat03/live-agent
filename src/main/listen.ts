/**
 * Understands speech Vosk is not sure about, on this PC. First a voice detector (0.6 MB) throws out
 * noise: speech models never answer "nothing", they make up sentences instead. Then Whisper (base)
 * tells the language. Urdu goes to AI4Bharat's IndicConformer, made for Urdu: it writes
 * a sentence down about 15 times faster than Whisper (small) and with half the mistakes. English goes to Whisper (small).
 *
 * Work starts in the short pauses while the user is still speaking, so most of it is done by the end.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { urduCommand } from '../renderer/live/urdu';
import type { Heard } from '../shared/types';
import { toUrduScript } from '../shared/urdu-script';
import { sherpa } from './engine';
import { log } from './logger';
import { dataDir } from './paths';
import { download, label } from './voice';

const HF = 'https://huggingface.co';
const WHISPER: Record<string, string> = { small: '8f3c18b358db4d1f2fc1eae49d75cd20989e4309', base: 'bb53ee204431c90d314c1cc08d28d23e5b7927cc' };
const URDU = `${HF}/OpenVoiceOS-Model-Exports/ai4bharat-indicconformer-ur-onnx/resolve/c93610bb4c08642b1e48b6f17b2141d5446898fc`;
const VAD = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx';
const RATE = 16000;
const MIN_SPEECH = 0.35; // seconds of real voice a sentence needs
/** What Whisper calls Urdu when it isn't sure. */
const LIKE_URDU = /^(ur|hi|pa|bn|sd|ne|mr|gu|ps|fa|ar|ta|te|si|ml|kn)$/;

const home = () => path.join(dataDir(), 'models');

async function whisperFiles(size: 'small' | 'base', onPct: (pct: number) => void) {
  const at = (f: string) => path.join(home(), `whisper-${size}`, `${size}-${f}`);
  const url = (f: string) => `${HF}/csukuangfj/sherpa-onnx-whisper-${size}/resolve/${WHISPER[size]}/${size}-${f}`;
  for (const f of ['tokens.txt', 'encoder.int8.onnx', 'decoder.int8.onnx']) await download(url(f), at(f), f.startsWith('tokens') ? undefined : onPct);
  return { encoder: at('encoder.int8.onnx'), decoder: at('decoder.int8.onnx'), tokens: at('tokens.txt') };
}

async function urduFiles(onPct: (pct: number) => void) {
  const dir = path.join(home(), 'urdu');
  const model = path.join(dir, 'labelled.onnx'), tokens = path.join(dir, 'vocab.txt'), raw = path.join(dir, 'raw.onnx');
  await download(`${URDU}/vocab.txt`, tokens);
  // The full-size model on purpose: the small int8 one is 7 times slower on laptops without AI instructions.
  await download(`${URDU}/model.onnx_data`, path.join(dir, 'model.onnx_data'), onPct);
  if (!fs.existsSync(model)) {
    await download(`${URDU}/model.onnx`, raw);
    // The engine wants to find these facts inside the file.
    const facts = { vocab_size: '256', subsampling_factor: '4', normalize_type: 'per_feature', model_type: 'EncDecCTCModelBPE' };
    fs.appendFileSync(raw, Buffer.concat(Object.entries(facts).map(([k, v]) => label(k, v))));
    fs.renameSync(raw, model);
  }
  return { model, tokens };
}

const recognizer = async (modelConfig: object) =>
  (await sherpa()).OfflineRecognizer.createAsync({ featConfig: { sampleRate: RATE, featureDim: 80 }, modelConfig: { numThreads: 2, provider: 'cpu', debug: 0, ...modelConfig } });

/** Larger than the others, and clear English never needs it (Vosk does that), so it only comes in early when memory is plentiful. */
let english: Promise<any> | null = null;
function englishEars(): Promise<any> {
  english ??= whisperFiles('small', () => {}).then(({ tokens, ...w }) => recognizer({ whisper: { ...w, language: 'en', task: 'transcribe', tailPaddings: -1 }, tokens }));
  english.catch(() => (english = null));
  return english;
}

let loading: Promise<{ which: any; urdu: any; voices: () => any }> | null = null;
let ready = false;
let failedAt = 0;
export function prepareEars(onPct: (pct: number) => void = () => {}) {
  if (!loading && Date.now() - failedAt > 120_000) {
    loading = (async () => {
      const u = await urduFiles(onPct), base = await whisperFiles('base', onPct);
      const s = await sherpa();
      const vad = path.join(home(), 'silero_vad.onnx');
      await download(VAD, vad);
      const voices = () => new s.Vad({ sileroVad: { model: vad, threshold: 0.5, minSpeechDuration: 0.1, minSilenceDuration: 0.1, windowSize: 512 }, sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: 0 }, 60);
      const urdu = await recognizer({ nemoCtc: { model: u.model }, tokens: u.tokens });
      const which = new s.SpokenLanguageIdentification({ whisper: { encoder: base.encoder, decoder: base.decoder }, numThreads: 2, provider: 'cpu', debug: 0 });
      // The first sentence a model hears is slower, so let that be silence.
      await words(urdu, new Float32Array(RATE));
      ready = true;
      log('info', 'listen', 'Urdu listening is ready');
      if (os.freemem() > 2.2e9) englishEars().catch((e) => log('warn', 'listen', `English listening: ${e?.message ?? e}`));
      return { which, urdu, voices };
    })();
    loading.catch((e) => {
      loading = null;
      failedAt = Date.now();
      log('warn', 'listen', `Urdu listening is not available: ${e?.message ?? e}`);
    });
  }
  return loading ?? Promise.reject(new Error('Not available right now'));
}

async function words(ear: any, samples: Float32Array): Promise<string> {
  const s = ear.createStream();
  s.acceptWaveform({ samples, sampleRate: RATE });
  await ear.decodeAsync(s);
  return String(ear.getResult(s).text).trim();
}

/** Things Whisper writes when there are no real words: it learned from video subtitles. */
const MADE_UP = /^\W*(you|bye|the|so|oh|uh|um|hmm+|thank you( very much| for watching)?|thanks( for watching)?|please subscribe.*|subtitles? by.*|music|applause|موسیقی|سبسکرائب.*|.*سبسکرائب کریں.*)\W*$/i;
/** "ہاں ہاں ہاں ہاں": the same words over and over are noise, not speech. */
const looping = (t: string) => {
  const w = t.split(/\s+/);
  return w.length >= 5 && new Set(w).size <= w.length / 3;
};

/** The sentence being spoken now: what has been written down already, and up to which sample. */
interface Talk { id: number; done: number; parts: string[]; draft: string; draftTo: number; lang: 'en' | 'ur' | null }
let talk: Talk = { id: -1, done: 0, parts: [], draft: '', draftTo: 0, lang: null };
let before: 'en' | 'ur' = 'en'; // language of the sentence before
let line: Promise<unknown> = Promise.resolve();
let busy = 0;
let newest = 0;

/**
 * What was said. text is '' when it was only noise. null if the models aren't here yet, or if this was
 * only a pause (final = false). englishConf = how sure Vosk was that it heard English
 * (0 to 1; spoken Urdu scores 0.2 to 0.6, and 1 also stands for "Vosk has no opinion"). One at a time: two at once on a small PC take more than twice as long.
 */
export async function hear(pcm: Int16Array, id: number, final: boolean, englishConf = 0): Promise<Heard | null> {
  if (!ready) {
    prepareEars().catch(() => {});
    return null;
  }
  if (!final && busy) return null; // head starts are only worth it when nothing else is waiting
  if (final) newest = id;
  busy++;
  const job = line.then(() => (final && id < newest - 1 ? { text: '', lang: before } : listen(pcm, id, final, englishConf))); // far behind: people have moved on
  line = job.catch(() => {});
  try {
    const heard = await job;
    // In a pause: the Urdu words so far, so that a first clear command can start already.
    if (!final && talk.id === id && (talk.lang ?? before) === 'ur') return { text: [...talk.parts, talk.draft].filter(Boolean).join(' '), lang: 'ur' };
    return heard;
  } finally {
    busy--;
  }
}

async function listen(pcm: Int16Array, id: number, final: boolean, englishConf: number): Promise<Heard | null> {
  const { which, urdu, voices } = await prepareEars();
  const t0 = Date.now();
  if (talk.id !== id) talk = { id, done: 0, parts: [], draft: '', draftTo: 0, lang: null };
  const samples = Float32Array.from(pcm, (v) => v / 32768);
  const voice = (from: number) => {
    const vad = voices();
    let n = 0;
    for (let i = from; i + 512 <= samples.length; i += 512) {
      vad.acceptWaveform(samples.slice(i, i + 512));
      if (vad.isDetected()) n++;
    }
    return (n * 512) / RATE;
  };
  const whole = () => [...talk.parts, talk.draft].filter(Boolean).join(' ');
  const answer = (text: string, lang: 'en' | 'ur', how: string): Heard => {
    text = text.replace(/[[(*♪][^\])*♪]*[\])*♪]?/g, ' ').replace(/\s+/g, ' ').trim(); // "[BLANK_AUDIO]", "(phone ringing)": sounds, not words
    if (!/[\p{L}\p{N}]/u.test(text) || MADE_UP.test(text) || looping(text)) text = '';
    if (text) before = lang;
    log('info', 'listen', `${lang === 'ur' ? 'Urdu' : 'English'} ${how}: ${(samples.length / RATE).toFixed(1)} s of sound in ${Date.now() - t0} ms`);
    return { text, lang };
  };
  // Only silence since the last pause: the words are already here.
  if (talk.lang === 'ur' && whole() && voice(Math.max(talk.done, talk.draftTo)) < 0.1) return final ? answer(whole(), 'ur', 'ready early') : null;
  if (!talk.parts.length) {
    const seconds = voice(0);
    if (seconds < MIN_SPEECH) {
      if (final) log('info', 'listen', `Ignored noise (${seconds.toFixed(2)} s of voice)`);
      return final ? { text: '', lang: 'en' } : null;
    }
  }
  const urduFrom = async (from: number) => toUrduScript(await words(urdu, samples.subarray(from)));
  if (!talk.parts.length) {
    // In the middle of an Urdu conversation the next sentence is most likely Urdu too: write it down
    // at once, and ask which language it was only if Vosk half understood it as English.
    if (before === 'ur') {
      if (talk.draftTo < samples.length && (!talk.draft || voice(talk.draftTo) >= 0.1)) {
        talk.draft = await urduFrom(0);
        talk.draftTo = samples.length;
      }
      if (!final) return null;
      if (urduCommand(talk.draft) || englishConf < 0.65) return answer(talk.draft, 'ur', 'guessed');
    }
    const first = which.createStream();
    first.acceptWaveform({ samples: samples.slice(0, RATE * 5), sampleRate: RATE });
    const lang = which.compute(first);
    talk.lang = LIKE_URDU.test(lang) ? 'ur' : 'en';
    log('info', 'listen', `Language ${lang} after ${Date.now() - t0} ms`);
  }
  if (talk.lang === 'ur') {
    if (talk.draft && before === 'ur' && voice(talk.draftTo) < 0.1) return final ? answer(whole(), 'ur', 'checked') : null;
    const t = await urduFrom(talk.done);
    // A long enough piece is kept for good; a short one is heard again with what follows.
    if (samples.length - talk.done >= RATE * 2) {
      talk.parts.push(t);
      talk.done = samples.length;
      talk.draft = '';
    } else talk.draft = t;
    talk.draftTo = samples.length;
    return final ? answer(whole(), 'ur', 'written') : null;
  }
  if (!final) return null; // Whisper needs the whole sentence
  // The engine allows only so many letters per second of sound: silence at the end makes room.
  const room = new Float32Array(Math.min(samples.length * 2, RATE * 29));
  room.set(samples.subarray(0, room.length));
  return answer(await words(await englishEars(), room), 'en', 'written');
}
