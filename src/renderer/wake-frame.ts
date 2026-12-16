/**
 * Runs inside an isolated frame (wakehost:// origin with its own CSP): Vosk's WebAssembly glue
 * needs eval, which the HUD itself must never allow. Receives audio via postMessage, reports wakes.
 */
import { createModel, type Model } from 'vosk-browser';

let model: Model | null = null;
let rec: any = null;
let names: string[] = [];
let last = 0;

// Free dictation for offline mode, created on first use (the wake recognizer only knows the name).
let dict: any = null;
let words: { word: string; conf: number }[] = [];
let ending = false;
function dictation() {
  if (dict || !model) return dict;
  dict = new model.KaldiRecognizer(16000);
  dict.setWords(true);
  dict.on('result', (r: any) => {
    words.push(...(r.result?.result ?? []));
    if (ending) reply();
  });
  dict.on('partialresult', (r: any) => {
    const so = [...words.map((w) => w.word), r.result?.partial].filter(Boolean).join(' ');
    if (so && so !== partial) post({ type: 'partial', text: (partial = so) });
  });
  return dict;
}
let partial = '';
function reply() {
  ending = false;
  const text = words.map((w) => w.word).join(' ');
  const conf = words.length ? Math.min(...words.map((w) => w.conf)) : 0;
  words = [];
  partial = '';
  post({ type: 'dictation', text, conf });
}

const post = (m: object) => parent.postMessage(m, '*');

function check(text: string) {
  const said = (text || '').toLowerCase();
  const hit = names.find((n) => new RegExp(`\\b${n}\\b`).test(said));
  if (hit && Date.now() - last > 2500) {
    last = Date.now();
    post({ type: 'wake', word: hit });
  }
}

addEventListener('message', async (e: MessageEvent) => {
  const m = e.data;
  if (m?.type === 'init') {
    try {
      model ??= await createModel(m.modelUrl, -1);
      rec?.remove();
      names = m.names;
      rec = new model.KaldiRecognizer(16000, JSON.stringify([...names, '[unk]']));
      rec.on('partialresult', (r: any) => check(r.result?.partial));
      rec.on('result', (r: any) => check(r.result?.text));
      dictation(); // ready before the first sentence
      post({ type: 'ready' });
    } catch (err: any) {
      post({ type: 'error', message: String(err?.message ?? err) });
    }
  } else if (m?.type === 'audio' && rec) {
    rec.acceptWaveformFloat(m.data as Float32Array, 16000);
  } else if (m?.type === 'dictate') {
    dictation()?.acceptWaveformFloat(m.data as Float32Array, 16000);
  } else if (m?.type === 'dictate-end') {
    if (!dict) return reply();
    ending = true;
    dict.retrieveFinalResult();
  }
});
post({ type: 'loaded' });
