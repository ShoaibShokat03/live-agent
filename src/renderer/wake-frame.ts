/**
 * Runs inside an isolated frame (wakehost:// origin with its own CSP): Vosk's WebAssembly glue
 * needs eval, which the HUD itself must never allow. Receives audio via postMessage, reports wakes.
 */
import { createModel, type Model } from 'vosk-browser';

let model: Model | null = null;
let rec: any = null;
let names: string[] = [];
let last = 0;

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
      post({ type: 'ready' });
    } catch (err: any) {
      post({ type: 'error', message: String(err?.message ?? err) });
    }
  } else if (m?.type === 'audio' && rec) {
    rec.acceptWaveformFloat(m.data as Float32Array, 16000);
  }
});
post({ type: 'loaded' });
