/**
 * Wake on name, fully offline: Vosk (WebAssembly, ~41 MB English model, downloaded once) listens
 * ONLY for the assistant's name using a tiny grammar, so it's light and accurate. While asleep,
 * no audio leaves the PC; when the name is heard the assistant wakes and goes live.
 *
 * Vosk runs in an isolated frame (see wake-frame.ts) because its WebAssembly glue needs eval,
 * which the HUD's own security policy forbids.
 */
import { hud } from '../bridge';

const RING_SECONDS = 1.6;
const FRAME_URL = 'wakehost://app/wake.html';

export class WakeWord {
  private frame?: HTMLIFrameElement;
  private loading?: Promise<void>;
  private names: string[] = [];
  /** Recent audio, replayed to Gemini on wake so "JARVIS, open Chrome" works in one breath. */
  private ring: Int16Array[] = [];
  ready = false;
  /** The words of the sentence being dictated, as far as they are known. */
  onPartial: (text: string) => void = () => {};

  constructor(private onWake: (heard: string, recent: Int16Array[]) => void) {
    addEventListener('message', (e) => {
      if (e.source !== this.frame?.contentWindow) return;
      if (e.data?.type === 'partial') return this.onPartial(e.data.text);
      if (e.data?.type !== 'wake') return;
      this.onWake(e.data.word, this.ring.slice());
      this.ring = [];
    });
  }

  private ensureFrame(): Promise<HTMLIFrameElement> {
    if (this.frame) return Promise.resolve(this.frame);
    return new Promise((resolve, reject) => {
      const f = document.createElement('iframe');
      f.src = FRAME_URL;
      f.style.display = 'none';
      const onMsg = (e: MessageEvent) => {
        if (e.source === f.contentWindow && e.data?.type === 'loaded') {
          removeEventListener('message', onMsg);
          this.frame = f;
          resolve(f);
        }
      };
      addEventListener('message', onMsg);
      setTimeout(() => reject(new Error('wake frame did not load')), 15000);
      document.body.append(f);
    });
  }

  /** Load (and on first use download) the model; grammar = the assistant's name(s). */
  init(names: string[]) {
    const words = [...new Set(names.flatMap((n) => n.toLowerCase().split(/[^a-z]+/)).filter((w) => w.length >= 3))];
    if (this.loading && words.join() === this.names.join()) return this.loading;
    this.names = words;
    this.ready = false;
    this.loading = (async () => {
      await hud.wakeModel(); // ensures the model file exists locally
      const f = await this.ensureFrame();
      await new Promise<void>((resolve, reject) => {
        const onMsg = (e: MessageEvent) => {
          if (e.source !== f.contentWindow) return;
          if (e.data?.type === 'ready') {
            removeEventListener('message', onMsg);
            resolve();
          } else if (e.data?.type === 'error') {
            removeEventListener('message', onMsg);
            reject(new Error(e.data.message));
          }
        };
        addEventListener('message', onMsg);
        f.contentWindow!.postMessage({ type: 'init', names: words, modelUrl: 'models://vosk/model.tar.gz' }, '*');
      });
      this.ready = true;
    })();
    this.loading.catch(() => (this.loading = undefined));
    return this.loading;
  }

  /** Offline dictation: stream one sentence in, then ask for the words. */
  dictate(pcm: Int16Array) {
    if (!this.ready || !this.frame?.contentWindow) return;
    const f32 = Float32Array.from(pcm, (v) => v / 32768);
    this.frame.contentWindow.postMessage({ type: 'dictate', data: f32 }, '*', [f32.buffer]);
  }

  endDictation(): Promise<{ text: string; conf: number }> {
    const w = this.frame?.contentWindow;
    if (!this.ready || !w) return Promise.resolve({ text: '', conf: 0 });
    return new Promise((resolve) => {
      const finish = (r: { text: string; conf: number }) => {
        clearTimeout(t);
        removeEventListener('message', onMsg);
        resolve(r);
      };
      const onMsg = (e: MessageEvent) => e.source === w && e.data?.type === 'dictation' && finish({ text: e.data.text, conf: e.data.conf });
      const t = setTimeout(() => finish({ text: '', conf: 0 }), 1500);
      addEventListener('message', onMsg);
      w.postMessage({ type: 'dictate-end' }, '*');
    });
  }

  feed(pcm: Int16Array) {
    this.ring.push(pcm);
    const max = Math.ceil((RING_SECONDS * 16000) / pcm.length);
    if (this.ring.length > max) this.ring.splice(0, this.ring.length - max);
    if (!this.ready || !this.frame?.contentWindow) return;
    const f32 = Float32Array.from(pcm, (v) => v / 32768);
    this.frame.contentWindow.postMessage({ type: 'audio', data: f32 }, '*', [f32.buffer]);
  }
}
