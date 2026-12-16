/**
 * Who is talking, fully on this PC: 3D-Speaker CAM++ (28 MB, downloaded once, about 0.1 s per
 * sentence) turns a voice into 192 numbers; the same person gives nearly the same numbers.
 * Good for greeting the right person, NOT proof of identity: a recording can fool it.
 */
import path from 'node:path';
import { sherpa } from './engine';
import { dataDir } from './paths';
import { download } from './voice';

const FILE = '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx';
const URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/${FILE}`;
/**
 * Measured on 9 speakers (3 real, 6 generated; English, Urdu, Chinese): same person 0.63 or more,
 * different people 0.48 or less. The best match must also beat the runner-up.
 */
export const VOICE_THRESHOLD = 0.56;
export const VOICE_MARGIN = 0.05;

let loading: Promise<any> | null = null;
export function loadVoiceModel(onProgress?: (pct: number) => void): Promise<any> {
  loading ??= (async () => {
    const model = path.join(dataDir(), 'models', FILE);
    await download(URL, model, onProgress);
    const { SpeakerEmbeddingExtractor } = await sherpa();
    const e = new SpeakerEmbeddingExtractor({ model, numThreads: 2, provider: 'cpu' });
    onProgress?.(100);
    return e;
  })();
  loading.catch(() => (loading = null)); // allow retry after a failed download
  return loading;
}

/** 16 kHz mono PCM16 -> the voice as a list of numbers of length 1. */
export async function embedVoice(pcm: Int16Array): Promise<number[]> {
  if (pcm.length < 16000 * 0.8) throw new Error('Need at least ~1 second of speech');
  const e = await loadVoiceModel();
  const s = e.createStream();
  s.acceptWaveform({ sampleRate: 16000, samples: Float32Array.from(pcm, (v) => v / 32768) });
  s.inputFinished();
  const v = Array.from(e.compute(s, false) as Float32Array);
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

export const cosine = (a: number[], b: number[]) => (a.length === b.length ? a.reduce((s, v, i) => s + v * b[i], 0) : 0);

/** Man's or woman's voice, learned from 109 labelled speakers. null = not clear. A hint only. */
export function voiceSex(v: number[]): 'male' | 'female' | null {
  const z = v.reduce((s, x, i) => s + x * SEX[i], BIAS);
  return z > 0.4 ? 'male' : z < -0.4 ? 'female' : null;
}
const BIAS = 1.249;
// prettier-ignore
const SEX = [0.23, -0.76, 0.44, 0.13, 0.1, -1.3, -2.27, 0.01, -0.52, 1.07, -1.32, -1.56, 0.88, 1.55, -2.29, -2.75, 0.58, 0.2, 1.2, 0.5, -1.46, -2.05, 0.11, -0.96, -0.69, -1.33, -1.59, 1.55, 1.69, 0.24, 0.29, 0.34, 2.24, 0.33, 0.69, -0.65, -0.31, -0.23, -0.49, -0.33, 0.16, -1.3, -1.11, -1.01, 0.58, -1.49, 0.03, -0.58, -3.17, 0.1, -0.8, -1.96, 0.8, 1.02, -0.59, 1.24, 0.85, -1.32, 0.78, -0.42, -1.7, 1.16, 0.66, 3.09, 0.69, -0.74, 0.92, -0.74, -0.08, 1.64, -1.46, 0.37, -1.71, 1.79, -0.97, -0.25, -2.12, -0.62, 1.96, 1.32, -1.21, -0.98, 1.06, -0.2, 0.67, -0.59, 1.87, -1.31, 0.79, 2.52, -0.75, -0.33, 0.51, 1.12, -0.4, -1.04, 1.33, -0.09, 0.43, 0.1, 0.02, -2.04, -0.27, 0.27, 1.05, 0.07, 0.57, 1.12, -0.94, -0.38, -0.84, 1.55, 0.9, -0.49, -0.79, 0.47, 1.34, 0.37, -0.29, 0.49, -1.03, 0.09, -0.7, -1.01, -0.14, 0.73, 2.47, -0.82, -1.98, 0.01, -0.24, -1.47, -0.45, 0.08, 0.21, -2.02, 0.64, -1.03, -0.72, -1.06, 0.94, -1.04, -0.93, 0.63, -1.6, -1.4, 0.35, 2.24, 0.04, 1.37, 0.18, -0.41, -0.89, -1.27, 0.77, -0.6, -0.66, 0.16, 1.43, 0.74, 0.04, 0.44, -0.32, -1, 0.09, 1.5, -0.89, 0.15, -0.86, -0.9, -1.04, -1.05, 0.08, -2.15, 0.56, -1.91, 2.05, -0.64, -1.4, -1.47, -1.55, 1.14, -1.84, -0.92, -1.63, 0.5, -0.85, -0.07, 0.28, -1.1, 1.2, -1.09];
