/**
 * Drawing with the mouse in Paint (or any drawing app in front): shapes with outline and fill
 * colours, the model's own lines, and the paint bucket wherever it chooses. The model composes the
 * picture; this only turns its 0-100 page coordinates into exact mouse strokes.
 */
import { screen } from 'electron';
import { guard } from '../guard';
import { scanElements, type Element } from '../native/elements';
import { click, cursorPos, focusWindow, glide, isWindows, listWindows, mouseDown, mouseUp, setCursor, sleep, type WinInfo } from '../native/win32';
import { captureScreen } from '../vision';
import { obj, type ToolDef } from './registry';

type Pt = [number, number];
type Stroke = Pt[];
/** A drawing in a 0-1 box: strokes, and the points inside each closed part for the paint bucket. */
interface Art {
  strokes: Stroke[];
  fills: Pt[];
}

const ring = (cx: number, cy: number, rx: number, ry = rx, n = 44, from = 0, to = Math.PI * 2): Stroke =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = from + ((to - from) * i) / n;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as Pt;
  });
const box = (x1: number, y1: number, x2: number, y2: number): Stroke => [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]];

/** Shapes in a 0-1 box. */
const SHAPES: Record<string, () => Art> = {
  line: () => ({ strokes: [[[0, 0.5], [1, 0.5]]], fills: [] }),
  circle: () => ({ strokes: [ring(0.5, 0.5, 0.5)], fills: [[0.5, 0.5]] }),
  square: () => ({ strokes: [box(0, 0, 1, 1)], fills: [[0.5, 0.5]] }),
  rectangle: () => ({ strokes: [box(0, 0.2, 1, 0.8)], fills: [[0.5, 0.5]] }),
  triangle: () => ({ strokes: [[[0.5, 0], [1, 1], [0, 1], [0.5, 0]]], fills: [[0.5, 0.7]] }),
  star: () => ({
    strokes: [Array.from({ length: 11 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 ? 0.2 : 0.5;
      return [0.5 + r * Math.cos(a), 0.52 + r * Math.sin(a)] as Pt;
    })],
    fills: [[0.5, 0.55]],
  }),
  heart: () => ({
    strokes: [Array.from({ length: 49 }, (_, i) => {
      const t = (i / 48) * Math.PI * 2;
      const x = 16 * Math.sin(t) ** 3;
      const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
      return [0.5 + x / 34, 0.45 - y / 34] as Pt;
    })],
    fills: [[0.5, 0.5]],
  }),
  house: () => ({
    strokes: [box(0.1, 0.45, 0.9, 1), [[0, 0.45], [0.5, 0], [1, 0.45], [0, 0.45]], box(0.42, 0.72, 0.58, 1), box(0.18, 0.58, 0.34, 0.72), box(0.66, 0.58, 0.82, 0.72)],
    fills: [[0.5, 0.3], [0.26, 0.85]],
  }),
  smiley: () => ({ strokes: [ring(0.5, 0.5, 0.5), ring(0.33, 0.38, 0.06, 0.06, 14), ring(0.67, 0.38, 0.06, 0.06, 14), ring(0.5, 0.52, 0.27, 0.27, 16, 0.15 * Math.PI, 0.85 * Math.PI)], fills: [[0.5, 0.15]] }),
  sun: () => ({
    strokes: [ring(0.5, 0.5, 0.25), ...Array.from({ length: 8 }, (_, i) => {
      const a = (i * Math.PI) / 4;
      return [[0.5 + 0.33 * Math.cos(a), 0.5 + 0.33 * Math.sin(a)], [0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)]] as Stroke;
    })],
    fills: [[0.5, 0.5]],
  }),
  tree: () => ({ strokes: [box(0.43, 0.66, 0.57, 1), ring(0.5, 0.36, 0.3)], fills: [[0.5, 0.36]] }),
  arrow: () => ({ strokes: [[[0, 0.5], [1, 0.5]], [[0.75, 0.3], [1, 0.5], [0.75, 0.7]]], fills: [] }),
};
export const SHAPE_NAMES = Object.keys(SHAPES);

/** Paint's palette: two rows of ten, in this order, with these exact colours. */
const PALETTE: [string, [number, number, number]][] = [
  ['Black', [0, 0, 0]], ['Gray-50%', [127, 127, 127]], ['Dark red', [136, 0, 21]], ['Red', [237, 28, 36]], ['Orange', [255, 127, 39]],
  ['Yellow', [255, 242, 0]], ['Green', [34, 177, 76]], ['Turquoise', [0, 162, 232]], ['Indigo', [63, 72, 204]], ['Purple', [163, 73, 164]],
  ['White', [255, 255, 255]], ['Gray-25%', [195, 195, 195]], ['Brown', [185, 122, 87]], ['Rose', [255, 174, 201]], ['Gold', [255, 201, 14]],
  ['Light yellow', [239, 228, 176]], ['Lime', [181, 230, 29]], ['Light turquoise', [153, 217, 234]], ['Blue-gray', [112, 146, 190]], ['Lavender', [200, 191, 231]],
];

/** Paint's colour boxes, by everyday names. */
const COLORS: Record<string, string> = {
  black: 'Black', gray: 'Gray-50%', grey: 'Gray-50%', 'dark gray': 'Gray-50%', 'light gray': 'Gray-25%', 'light grey': 'Gray-25%', silver: 'Gray-25%',
  white: 'White', red: 'Red', 'dark red': 'Dark red', maroon: 'Dark red', orange: 'Orange', yellow: 'Yellow', gold: 'Gold', 'light yellow': 'Light yellow', cream: 'Light yellow',
  green: 'Green', 'dark green': 'Green', 'light green': 'Lime', lime: 'Lime', grass: 'Lime', blue: 'Indigo', 'dark blue': 'Indigo', navy: 'Indigo', indigo: 'Indigo',
  'light blue': 'Light turquoise', sky: 'Light turquoise', 'sky blue': 'Light turquoise', turquoise: 'Turquoise', cyan: 'Turquoise', teal: 'Turquoise',
  purple: 'Purple', violet: 'Purple', lavender: 'Lavender', pink: 'Rose', rose: 'Rose', brown: 'Brown', 'blue gray': 'Blue-gray', 'blue grey': 'Blue-gray',
};
const colorName = (c?: string) => (c ? COLORS[c.toLowerCase().replace(/[-_]/g, ' ').trim()] ?? c : null);

/** "10,90 50,10 90,90 | 30,60 70,60" -> strokes in a 0-1 box. */
function parsePath(path: string): Stroke[] {
  return path
    .split('|')
    .map((s) => (s.match(/-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?/g) ?? []).map((p) => p.split(',').map((n) => Math.min(100, Math.max(0, Number(n))) / 100) as Pt))
    .filter((s) => s.length >= 2);
}

const PLACES: Record<string, Pt> = { center: [0.5, 0.5], left: [0.22, 0.5], right: [0.78, 0.5], top: [0.5, 0.25], bottom: [0.5, 0.75], top_left: [0.22, 0.25], top_right: [0.78, 0.25], bottom_left: [0.22, 0.75], bottom_right: [0.78, 0.75] };
const SIZES: Record<string, number> = { small: 0.25, medium: 0.45, large: 0.8 };

/** The drawing app in front, its drawing area, and its buttons (Paint). */
async function surface() {
  const all = listWindows().filter((x) => !/^electron/i.test(x.process) && !x.minimized && !x.dialog);
  const w = all.find((x) => x.focused) ?? all.find((x) => /mspaint/i.test(x.process)) ?? all[0];
  if (!w) throw new Error('Open Paint or another drawing app first.');
  focusWindow(w.hwnd);
  await sleep(150);
  const r = w.rect;
  if (!/mspaint/i.test(w.process)) return { win: w, area: { x: r.x + r.w * 0.15, y: r.y + r.h * 0.2, w: r.w * 0.7, h: r.h * 0.65 }, els: [] as Element[], paint: false };
  const els = await scanElements(w.hwnd, 400, true).catch(() => [] as Element[]);
  const look = await paintLook(w);
  return { win: w, area: look.page, els, paint: true, swatch: look.swatch };
}

/**
 * Paint does not tell Windows where its page is or name its colour boxes, so both are found in a
 * screenshot: the page is the area surrounded by Paint's blue-grey background, and the palette is
 * found from its red box (the other nineteen sit on a fixed grid around it).
 */
async function paintLook(w: WinInfo) {
  const k = screen.getPrimaryDisplay().scaleFactor || 1;
  const d = screen.getPrimaryDisplay();
  const shot = await captureScreen(Math.round(d.size.width * k), false);
  const img = shot.image;
  const { width: W, height: H } = img.getSize();
  const bmp = img.toBitmap(); // BGRA
  const s = W / (d.size.width * k); // screen pixels -> picture pixels
  const px = (x: number, y: number): [number, number, number] => {
    const i = (Math.min(H - 1, Math.max(0, Math.round(y * s))) * W + Math.min(W - 1, Math.max(0, Math.round(x * s)))) * 4;
    return [bmp[i + 2], bmp[i + 1], bmp[i]];
  };
  const bg = ([r, g, b]: number[]) => r >= 170 && r <= 232 && b > r + 10 && b >= g && g >= r - 4; // Paint's blue-grey surround
  const near = (a: number[], b: number[], t = 18) => Math.abs(a[0] - b[0]) <= t && Math.abs(a[1] - b[1]) <= t && Math.abs(a[2] - b[2]) <= t;
  const r = w.rect;
  const bottom = r.y + r.h - Math.round(55 * k), right = r.x + r.w - Math.round(30 * k);
  // The page's top: going down a column, the first thing after the blue-grey strip under the ribbon.
  const cx = r.x + Math.round(60 * k);
  let top = 0;
  for (let y = r.y + Math.round(90 * k), run = 0; y < bottom && !top; y++) {
    if (bg(px(cx, y))) run++;
    else if (run >= 2) top = y;
    else run = 0;
  }
  if (!top) top = r.y + Math.round(153 * k);
  let left = 0;
  for (let x = r.x, run = 0; x < r.x + Math.round(120 * k) && !left; x++) {
    if (bg(px(x, top + 3))) run++;
    else if (run >= 2) left = x;
    else run = 0;
  }
  if (!left) left = r.x + Math.round(14 * k);
  let pr = right;
  for (let x = left + 3, run = 0; x < right; x++) {
    if (!bg(px(x, top + 1))) run = 0;
    else if (++run >= 3) {
      pr = x - 3;
      break;
    }
  }
  let pb = bottom;
  for (let y = top + 3, run = 0; y < bottom; y++) {
    if (!bg(px(left + 1, y))) run = 0;
    else if (++run >= 3) {
      pb = y - 3;
      break;
    }
  }
  // The palette: find the red box above the page, measure the grid from it.
  const red = PALETTE[3][1], orange = PALETTE[4][1];
  let swatch: ((name: string) => { x: number; y: number } | null) = () => null;
  for (let y = r.y + Math.round(40 * k); y < top - 10; y++) {
    let x = r.x;
    while (x < r.x + r.w) {
      if (!near(px(x, y), red)) {
        x++;
        continue;
      }
      let e = x;
      while (e < r.x + r.w && near(px(e, y), red)) e++;
      const len = e - x;
      if (len >= 8 * k && len <= 22 * k) {
        let o = e;
        while (o < e + 30 * k && !near(px(o, y), orange)) o++;
        const pitch = o < e + 30 * k ? o - x : Math.round(22 * k);
        let yb = y;
        while (near(px(x + len / 2, yb), red)) yb++;
        const c0 = { x: x + len / 2 - 3 * pitch, y: (y + yb) / 2 };
        swatch = (name) => {
          const i = PALETTE.findIndex(([n]) => n.toLowerCase() === name.toLowerCase());
          return i < 0 ? null : { x: Math.round(c0.x + (i % 10) * pitch), y: Math.round(c0.y + Math.floor(i / 10) * pitch) };
        };
        return { page: { x: left, y: top, w: pr - left, h: pb - top }, swatch };
      }
      x = e;
    }
  }
  return { page: { x: left, y: top, w: pr - left, h: pb - top }, swatch };
}

/** Click one of Paint's own buttons (a tool or a colour) by its name. */
async function press(els: Element[], name: string) {
  const want = name.toLowerCase();
  const el = els.find((e) => e.n.toLowerCase() === want && e.w > 0) ?? els.find((e) => e.n.toLowerCase().startsWith(want) && e.w > 0 && e.w < 120);
  if (!el) return false;
  await glide(el.x + el.w / 2, el.y + el.h / 2, 60);
  await click('left');
  await sleep(120);
  return true;
}

/** Jump to a point with the button up: tell the guard it was us, not the user's hand. */
function jump(x: number, y: number) {
  setCursor(x, y);
  guard.moved(cursorPos());
}

async function stroke(points: { x: number; y: number }[]) {
  jump(points[0].x, points[0].y);
  await sleep(30);
  mouseDown('left');
  try {
    for (const p of points.slice(1)) await glide(p.x, p.y, 20);
    await sleep(25);
  } finally {
    mouseUp('left'); // never leave the button held
  }
  await sleep(40);
}

async function bucket(points: { x: number; y: number }[]) {
  for (const q of points) {
    jump(q.x, q.y);
    await sleep(30);
    await click('left');
    await sleep(80);
  }
}

export const drawTools: ToolDef[] = [
  {
    name: 'draw',
    description:
      'Draw with the mouse in Paint or the drawing app in front: shapes with outline and fill colours, your own lines, and the paint bucket (fill_at). Call it several times to build a picture.',
    parameters: obj({
      shape: { type: 'string', enum: SHAPE_NAMES },
      path: { type: 'string', description: 'Your own lines: x,y points from 0 to 100 across and down the page, e.g. "10,90 50,10 90,90". Separate strokes with |.' },
      size: { type: 'string', enum: Object.keys(SIZES), default: 'medium' },
      where: { type: 'string', enum: Object.keys(PLACES), default: 'center' },
      color: { type: 'string', description: 'Outline or line colour, e.g. black, red, blue, green' },
      fill: { type: 'string', description: 'Colour to fill the shape with, or to pour at fill_at (Paint)' },
      fill_at: { type: 'string', description: 'Pour the fill colour at these x,y points (0-100 of the page) without drawing, e.g. "50,10" for the sky' },
    }),
    timeoutMs: 120000,
    async run({ shape, path, size, where, color, fill, fill_at }, ctx) {
      if (!isWindows) throw new Error('Drawing works on Windows for now.');
      const art: Art | undefined = shape ? SHAPES[String(shape)]?.() : undefined;
      const lines = path ? parsePath(String(path)) : [];
      const pours = fill_at ? parsePath(`${fill_at} ${fill_at}`.replace(/\|/g, ' ')).flat() : [];
      if (!art && !lines.length && !pours.length) throw new Error(`Give a shape (${SHAPE_NAMES.join(', ')}), a path of x,y points, or fill_at points.`);
      if (pours.length && !fill) throw new Error('Say which colour to pour with fill.');
      const s = await surface();
      const page = s.area;
      const k = screen.getPrimaryDisplay().scaleFactor || 1;
      const m = s.paint ? Math.round(10 * k) : 0; // shapes keep off the page's edge and its resize handles
      const A = { x: page.x + m, y: page.y + m, w: page.w - 2 * m, h: page.h - 2 * m };
      const missing: string[] = [];
      const pick = async (c: string | null) => {
        if (!c || !s.paint) return;
        const at = s.swatch?.(c);
        if (!at) return void missing.push(c);
        await glide(at.x, at.y, 60);
        await click('left');
        await sleep(100);
      };
      const useTool = (name: string) => (s.paint ? press(s.els, name) : Promise.resolve(true));
      // Page coordinates: 0 and 100 lie just beyond the page's edge, so a line from 0 to 100 really splits it.
      const out = Math.round(6 * k);
      const axis = (v: number, from: number, size: number) => (v <= 0 ? from - out : v >= 1 ? from + size + out : Math.round(from + v * size));
      const inside = (v: number, from: number, size: number) => Math.min(Math.max(v, from + 2), from + size - 3);
      const onPage = ([x, y]: Pt) => ({ x: axis(x, page.x, page.w), y: axis(y, page.y, page.h) });
      const startable = (pts: { x: number; y: number }[]) => {
        const p = pts[0];
        const q = { x: inside(p.x, page.x, page.w), y: inside(p.y, page.y, page.h) };
        return q.x === p.x && q.y === p.y ? pts : [q, ...pts]; // a stroke must begin on the page
      };
      const drawn = await ctx.passthrough(async () => {
        let n = 0;
        if (lines.length) {
          await useTool('Pencil');
          await pick(colorName(color));
          for (const st of lines) await stroke(startable(st.map(onPage)));
          n += lines.length;
        }
        if (art) {
          const side = Math.min(A.w, A.h) * (SIZES[String(size)] ?? SIZES.medium);
          const [px, py] = PLACES[String(where)] ?? PLACES.center;
          const ox = Math.min(Math.max(A.x + A.w * px - side / 2, A.x), A.x + A.w - side);
          const oy = Math.min(Math.max(A.y + A.h * py - side / 2, A.y), A.y + A.h - side);
          const at = ([x, y]: Pt) => ({ x: Math.round(ox + x * side), y: Math.round(oy + y * side) });
          await useTool('Pencil');
          await pick(colorName(color));
          for (const st of art.strokes) await stroke(st.map(at));
          if (fill && art.fills.length && s.paint && (await useTool('Fill with color'))) {
            await pick(colorName(fill));
            await bucket(art.fills.map(at));
          }
          n += art.strokes.length;
        }
        if (pours.length && s.paint && (await useTool('Fill with color'))) {
          await pick(colorName(fill));
          await bucket(pours.map(onPage).map((p) => ({ x: inside(p.x, page.x, page.w), y: inside(p.y, page.y, page.h) })));
        }
        await useTool('Pencil');
        return n;
      });
      return { drew: [shape, lines.length && 'your lines', pours.length && `${fill} poured`].filter(Boolean).join(', '), strokes: drawn, in: s.paint ? 'Paint' : s.win.title, ...(missing.length ? { note: `Could not find these colours: ${missing.join(', ')}` } : {}) };
    }
  },
];
