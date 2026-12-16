/** Tells the model what its action did: waits for the screen to calm down, then compares it. */
import { gdiThumb } from './native/capture';
import { isWindows, sleep } from './native/win32';

const CHANGED = 0.004; // share of thumbnail pixels that must differ to count as a visible change
const CALM = 0.015; // the HUD itself animates a little; below this the screen is considered still

export const snapshot = (): Buffer | null => {
  if (!isWindows) return null;
  try {
    return gdiThumb();
  } catch {
    return null;
  }
};

export function difference(a: Buffer, b: Buffer): number {
  if (a.length !== b.length) return 1;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 28 || Math.abs(a[i + 1] - b[i + 1]) > 28 || Math.abs(a[i + 2] - b[i + 2]) > 28) n++;
  }
  return n / (a.length / 4);
}

/** Resolves once two frames in a row match (max ~1 s), so the next step sees a finished screen. */
export async function settle(before: Buffer | null, maxMs = 1000): Promise<'changed' | 'no visible change' | undefined> {
  if (!before) return undefined;
  const t0 = Date.now();
  await sleep(90);
  let prev = snapshot();
  while (prev && Date.now() - t0 < maxMs) {
    await sleep(70);
    const next = snapshot();
    if (!next) break;
    const calm = difference(prev, next) < CALM;
    prev = next;
    if (calm) break;
  }
  return prev ? (difference(before, prev) > CHANGED ? 'changed' : 'no visible change') : undefined;
}