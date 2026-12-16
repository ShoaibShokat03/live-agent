/**
 * Fast GDI screen capture that leaves out the JARVIS HUD.
 *
 * The HUD is a transparent *layered* window. Windows refuses to exclude layered windows from
 * capture via SetWindowDisplayAffinity, but a BitBlt from the screen DC *without* CAPTUREBLT
 * never includes layered windows — so the AI sees your real desktop, not JARVIS's widgets.
 * Also ~10x faster than Electron's desktopCapturer.
 */
import koffi from 'koffi';
import { nativeImage, screen, type NativeImage } from 'electron';

let g: ReturnType<typeof bind> | null = null;

function bind() {
  const user32 = koffi.load('user32.dll');
  const gdi32 = koffi.load('gdi32.dll');
  return {
    GetDC: user32.func('intptr_t __stdcall GetDC(intptr_t hwnd)'),
    ReleaseDC: user32.func('int __stdcall ReleaseDC(intptr_t hwnd, intptr_t hdc)'),
    CreateCompatibleDC: gdi32.func('intptr_t __stdcall CreateCompatibleDC(intptr_t hdc)'),
    CreateCompatibleBitmap: gdi32.func('intptr_t __stdcall CreateCompatibleBitmap(intptr_t hdc, int w, int h)'),
    SelectObject: gdi32.func('intptr_t __stdcall SelectObject(intptr_t hdc, intptr_t obj)'),
    BitBlt: gdi32.func('bool __stdcall BitBlt(intptr_t dst, int x, int y, int w, int h, intptr_t src, int sx, int sy, uint32_t rop)'),
    StretchBlt: gdi32.func('bool __stdcall StretchBlt(intptr_t dst, int x, int y, int w, int h, intptr_t src, int sx, int sy, int sw, int sh, uint32_t rop)'),
    SetStretchBltMode: gdi32.func('int __stdcall SetStretchBltMode(intptr_t hdc, int mode)'),
    GetDIBits: gdi32.func('int __stdcall GetDIBits(intptr_t hdc, intptr_t hbm, uint32_t start, uint32_t lines, void *bits, void *bmi, uint32_t usage)'),
    DeleteObject: gdi32.func('bool __stdcall DeleteObject(intptr_t obj)'),
    DeleteDC: gdi32.func('bool __stdcall DeleteDC(intptr_t hdc)'),
  };
}

const THUMB_W = 256, THUMB_H = 144;

/** Tiny BGRA copy of the whole primary screen: a few ms, enough to tell whether anything changed. */
export function gdiThumb(): Buffer {
  g ??= bind();
  const api = g;
  const { width, height } = screen.getPrimaryDisplay().size;
  const k = screen.getPrimaryDisplay().scaleFactor;
  const dc = api.GetDC(0);
  const mem = api.CreateCompatibleDC(dc);
  const bmp = api.CreateCompatibleBitmap(dc, THUMB_W, THUMB_H);
  const old = api.SelectObject(mem, bmp);
  try {
    api.SetStretchBltMode(mem, 4); // HALFTONE: averages pixels, so small text changes still show
    if (!api.StretchBlt(mem, 0, 0, THUMB_W, THUMB_H, dc, 0, 0, Math.round(width * k), Math.round(height * k), SRCCOPY)) throw new Error('StretchBlt failed');
    return readPixels(api, mem, bmp, THUMB_W, THUMB_H);
  } finally {
    api.SelectObject(mem, old);
    api.DeleteObject(bmp);
    api.DeleteDC(mem);
    api.ReleaseDC(0, dc);
  }
}

const SRCCOPY = 0x00cc0020; // deliberately NOT | CAPTUREBLT (0x40000000)

/**
 * Two-phase capture so the expensive part happens AFTER the HUD is back on screen:
 * gdiGrab() does only the BitBlt (a few ms, GPU-side copy); the returned read() converts pixels.
 */
export function gdiGrab(x: number, y: number, w: number, h: number): () => NativeImage {
  if (process.platform !== 'win32') throw new Error('GDI capture is Windows-only');
  g ??= bind();
  const api = g;
  const screenDC = api.GetDC(0);
  const memDC = api.CreateCompatibleDC(screenDC);
  const bmp = api.CreateCompatibleBitmap(screenDC, w, h);
  const old = api.SelectObject(memDC, bmp);
  const cleanup = () => {
    api.SelectObject(memDC, old);
    api.DeleteObject(bmp);
    api.DeleteDC(memDC);
    api.ReleaseDC(0, screenDC);
  };
  if (!api.BitBlt(memDC, 0, 0, w, h, screenDC, x, y, SRCCOPY)) {
    cleanup();
    throw new Error('BitBlt failed');
  }
  return () => {
    try {
      return readBitmap(api, memDC, bmp, w, h);
    } finally {
      cleanup();
    }
  };
}

/** Capture a physical-pixel rectangle of the screen as a NativeImage. */
export function gdiCapture(x: number, y: number, w: number, h: number): NativeImage {
  return gdiGrab(x, y, w, h)();
}

function readPixels(api: ReturnType<typeof bind>, memDC: number, bmp: number, w: number, h: number): Buffer {
  const bmi = Buffer.alloc(44);
  bmi.writeUInt32LE(40, 0); // biSize
  bmi.writeInt32LE(w, 4);
  bmi.writeInt32LE(-h, 8); // top-down rows
  bmi.writeUInt16LE(1, 12); // planes
  bmi.writeUInt16LE(32, 14); // BGRA
  const px = Buffer.alloc(w * h * 4);
  if (!api.GetDIBits(memDC, bmp, 0, h, px, bmi, 0)) throw new Error('GetDIBits failed');
  for (let i = 3; i < px.length; i += 4) px[i] = 255; // GDI leaves alpha at 0
  return px;
}

const readBitmap = (api: ReturnType<typeof bind>, memDC: number, bmp: number, w: number, h: number): NativeImage =>
  nativeImage.createFromBitmap(readPixels(api, memDC, bmp, w, h), { width: w, height: h });
