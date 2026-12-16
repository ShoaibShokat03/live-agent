/** A small dot that shows what JARVIS is doing. It grows a little with your voice or the assistant's. */

export type OrbState = 'offline' | 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';

const COLORS: Record<OrbState, string> = { offline: '#6b6f78', idle: '#9a9ea7', listening: '#7fb08a', thinking: '#c9a15f', speaking: '#7c9fd9', error: '#cf6a6a' };

export class Orb {
  state: OrbState = 'offline';
  private g: CanvasRenderingContext2D;
  private level = 0;
  private drawn = '';

  constructor(
    private canvas: HTMLCanvasElement,
    private sample: () => { mic: number; voice: number; spectrum: Uint8Array | null },
  ) {
    this.g = canvas.getContext('2d')!;
    setInterval(() => this.frame(), 66); // smooth enough for a dot, and leaves the processor to the AI
  }

  private frame() {
    const c = this.canvas, size = c.clientWidth;
    if (!size || document.hidden) return;
    const s = this.sample();
    this.level += (Math.min(1, Math.max(s.mic * 6, s.voice * 5)) - this.level) * 0.5;
    const busy = this.state === 'thinking';
    const turn = busy ? (performance.now() / 160) % (Math.PI * 2) : 0;
    const look = `${this.state} ${this.level.toFixed(1)} ${turn.toFixed(1)} ${size}`;
    if (look === this.drawn) return;
    this.drawn = look;
    const k = devicePixelRatio || 1, g = this.g, m = size / 2;
    c.width = c.height = size * k;
    g.scale(k, k);
    g.fillStyle = g.strokeStyle = COLORS[this.state];
    g.beginPath();
    g.arc(m, m, size * (0.2 + this.level * 0.1), 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = busy ? 1 : 0.35 + this.level * 0.4;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(m, m, size * 0.42, turn, turn + (busy ? 4 : Math.PI * 2));
    g.stroke();
  }
}
