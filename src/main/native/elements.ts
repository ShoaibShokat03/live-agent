/**
 * Platform-neutral on-screen elements: Windows UI Automation (uia.ts) or the macOS Accessibility
 * tree (mac.ts). Element boxes are in each platform's input units — physical pixels on Windows,
 * points on macOS — exactly what the mouse functions expect.
 */
import { clipboard } from 'electron';
import { chord, click, glide, sleep } from './win32';
import { isMac, scanMacWindow, type MacElement } from './mac';
import { actOn, scanWindow, type UiaElement } from './uia';

export type Element = UiaElement | MacElement;

/** hwnd/window id; null = the frontmost app's front window (macOS). */
export async function scanElements(id: number | null, max = 400, text = false): Promise<Element[]> {
  if (isMac) return scanMacWindow(id, max, text);
  if (id === null) throw new Error('A window is required');
  return scanWindow(id, max, text);
}

/** Press a button/tab/checkbox: accessibility "invoke" on Windows, a real click on macOS. */
export async function pressElement(el: Element, passthrough: <T>(fn: () => Promise<T>) => Promise<T>): Promise<string> {
  if (!isMac) {
    const r = await actOn(el.i, 'invoke').catch(() => null);
    if (r?.done) return r.via;
  }
  await passthrough(async () => {
    await glide(el.x + el.w / 2, el.y + el.h / 2);
    await click('left', 1);
  });
  return 'click';
}

/** Put text in a field: ValuePattern on Windows when available; otherwise click + select-all + paste. */
export async function setElementText(el: Element, text: string, passthrough: <T>(fn: () => Promise<T>) => Promise<T>): Promise<string> {
  if (!isMac) {
    const r = await actOn(el.i, 'set_text', text).catch(() => null);
    if (r?.done) return 'ValuePattern';
  }
  await passthrough(async () => {
    await glide(el.x + el.w / 2, el.y + el.h / 2);
    await click('left', 1);
  });
  await sleep(80);
  const saved = await clipboard.readText().catch(() => '');
  await clipboard.writeText(text);
  await chord('ctrl+a'); // ⌘A on macOS (chord translates)
  await chord('ctrl+v');
  await sleep(80);
  setTimeout(() => clipboard.writeText(saved).catch(() => {}), 300);
  return 'click+paste';
}

/** Current position of a previously scanned element (Windows only; macOS returns the scanned box). */
export async function liveRect(el: Element): Promise<Element> {
  if (isMac) return el;
  try {
    const live = await actOn(el.i, 'rect', '');
    if (live && live.w > 0 && !live.off) return { ...el, ...live };
  } catch {}
  return el;
}
