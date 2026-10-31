// Generates build/icon.png (1024×1024 arc-reactor) with no image libraries: raw RGBA → PNG via zlib.
import fs from 'node:fs';
import zlib from 'node:zlib';

const S = 1024, c = (S - 1) / 2; // 1024 px: macOS needs ≥512 for .icns; Windows downsizes
const px = Buffer.alloc(S * S * 4);
const GOLD = [255, 194, 61], RED = [255, 59, 59], DARK = [24, 6, 6], WHITE = [255, 240, 220];

// Coverage of a ring between radii [r0, r1] at distance d (1px anti-aliasing).
const ring = (d, r0, r1) => Math.max(0, Math.min(1, d - r0 + 0.5, r1 - d + 0.5));
const blend = (i, [r, g, b], a) => {
  if (a <= 0) return;
  const ia = px[i + 3] / 255, oa = a + ia * (1 - a);
  px[i] = Math.round((r * a + px[i] * ia * (1 - a)) / oa);
  px[i + 1] = Math.round((g * a + px[i + 1] * ia * (1 - a)) / oa);
  px[i + 2] = Math.round((b * a + px[i + 2] * ia * (1 - a)) / oa);
  px[i + 3] = Math.round(oa * 255);
};

// Design is specified on a 256-unit canvas; K scales it to S pixels (edges stay 1 px anti-aliased).
const K = S / 256;
const tri = [0, 1, 2].map((n) => -Math.PI / 2 + (n * 2 * Math.PI) / 3).map((a) => [Math.cos(a) * 60 * K, Math.sin(a) * 60 * K]);
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4, dx = x - c, dy = y - c, d = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    blend(i, DARK, ring(d, -1, 124 * K)); // background disc
    blend(i, GOLD, ring(d, 112 * K, 120 * K)); // outer ring
    // segmented middle ring (8 segments)
    const seg = ((ang + Math.PI) / (Math.PI * 2)) * 8;
    if (seg % 1 > 0.18) blend(i, GOLD, ring(d, 88 * K, 100 * K) * 0.9);
    blend(i, GOLD, ring(d, 70 * K, 74 * K) * 0.7); // inner thin ring
    // triangle (reactor) edges
    for (let n = 0; n < 3; n++) {
      const [ax, ay] = tri[n], [bx, by] = tri[(n + 1) % 3];
      const t = Math.max(0, Math.min(1, ((dx - ax) * (bx - ax) + (dy - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
      const dist = Math.hypot(dx - (ax + t * (bx - ax)), dy - (ay + t * (by - ay)));
      blend(i, RED, Math.max(0, Math.min(1, 3.5 * K - dist)));
    }
    // glowing core
    blend(i, RED, Math.max(0, 1 - d / (42 * K)) ** 1.4);
    blend(i, WHITE, Math.max(0, 1 - d / (16 * K)) ** 1.2);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const cr = Buffer.alloc(4);
  cr.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, cr]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
fs.mkdirSync('build', { recursive: true });
fs.writeFileSync('build/icon.png', png);
console.log(`build/icon.png ${png.length} bytes`);
