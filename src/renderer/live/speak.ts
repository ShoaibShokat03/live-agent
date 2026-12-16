/**
 * Offline voice output: natural neural voices (see main/voice.ts), prepared one sentence ahead so
 * there are no gaps. While a voice is still being downloaded, the system's own voice speaks.
 */
import type { VoiceLang } from '../../shared/types';
import { hud } from '../bridge';

const MALE = /david|mark|james|george|ryan|guy|daniel|alex|male/i;
const FEMALE = /zira|hazel|susan|eva|linda|heera|aria|jenny|samantha|female/i;

/** Urdu script gets the Urdu voice. A few English words inside an Urdu sentence stay with it. */
function langOf(text: string): VoiceLang {
  const urdu = (text.match(/[؀-ۿ]/g) ?? []).length;
  return urdu > text.length * 0.15 ? 'ur' : 'en';
}

export class Speaker {
  gender: 'male' | 'female' = 'male';
  rate = () => 1.08;
  endedAt = 0;
  /** How the last sentence was voiced (shown in tests). */
  lastVoice = '';
  private ctx?: AudioContext;
  private meter?: AnalyserNode;
  private td = new Float32Array(512);
  private waiting = 0;
  private turn = 0; // raised by stop(): sound made for an older turn is thrown away
  private line: Promise<void> = Promise.resolve();
  private next = 0;
  private playing = new Set<AudioBufferSourceNode>();
  private system = new Set<SpeechSynthesisUtterance>();

  get speaking() {
    return this.waiting > 0 || this.playing.size > 0 || this.system.size > 0;
  }

  say(text: string) {
    const clean = text.replace(/[*_`#>|]/g, '').replace(/https?:\/\/\S+/g, '').replace(/\p{Extended_Pictographic}/gu, '').trim();
    if (!/[\p{L}\p{N}]/u.test(clean)) return;
    const turn = this.turn, lang = langOf(clean);
    this.waiting++;
    this.line = this.line.then(async () => {
      if (turn !== this.turn) return;
      const a = await hud.voice.say(clean, lang, this.gender, this.rate()).catch(() => null);
      if (turn !== this.turn) return;
      this.waiting--;
      this.lastVoice = a ? `natural ${lang}` : `system ${lang}`;
      if (a) this.play(a);
      else this.saySystem(clean, lang);
      this.ended();
    });
  }

  private play(a: { samples: Float32Array; rate: number }) {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.meter = this.ctx.createAnalyser();
      this.meter.fftSize = 512;
      this.meter.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    const buf = this.ctx.createBuffer(1, a.samples.length, a.rate);
    buf.copyToChannel(new Float32Array(a.samples), 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.meter!);
    src.onended = () => {
      this.playing.delete(src);
      this.ended();
    };
    this.next = Math.max(this.next, this.ctx.currentTime + 0.02);
    src.start(this.next);
    this.next += buf.duration + 0.12; // a breath between sentences
    this.playing.add(src);
  }

  private saySystem(text: string, lang: VoiceLang) {
    const all = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang) && v.localService);
    const want = this.gender === 'female' ? FEMALE : MALE;
    const voice = all.find((v) => want.test(v.name) && /GB/.test(v.lang)) ?? all.find((v) => want.test(v.name)) ?? all[0];
    if (!voice) return; // no voice for this language: the subtitle still shows it
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = this.rate();
    u.onend = u.onerror = () => {
      this.system.delete(u);
      this.ended();
    };
    this.system.add(u);
    speechSynthesis.speak(u);
  }

  private ended() {
    if (!this.speaking) this.endedAt = performance.now();
  }

  stop() {
    this.turn++;
    if (!this.speaking) return;
    this.waiting = 0;
    for (const s of this.playing) {
      s.onended = null;
      s.stop();
    }
    this.playing.clear();
    this.next = 0;
    if (this.system.size) {
      this.system.clear();
      speechSynthesis.cancel();
    }
    this.endedAt = performance.now();
  }

  level() {
    if (this.playing.size && this.meter) {
      this.meter.getFloatTimeDomainData(this.td);
      return Math.sqrt(this.td.reduce((n, v) => n + v * v, 0) / this.td.length);
    }
    const t = performance.now() / 1000; // the system voice can't be metered
    return this.system.size ? 0.08 + 0.06 * Math.abs(Math.sin(t * 7.3) * Math.sin(t * 3.1)) : 0;
  }
}
