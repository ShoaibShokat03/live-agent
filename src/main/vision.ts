import { GoogleGenAI, MediaResolution, ThinkingLevel, Type } from '@google/genai';
import { desktopCapturer, screen, type NativeImage } from 'electron';
import type { ModelInfo, ModelList } from '../shared/types';
import { getConfig } from './config';
import { gdiGrab } from './native/capture';
import { localChat, localInfo } from './local-model';

/**
 * Hides the HUD for the duration of a capture. Windows can't exclude Electron's transparent
 * (DirectComposition) overlay from screen capture, so the HUD renders one invisible frame instead.
 */
type Guard = <T>(fn: () => T) => T;
let guard: Guard = (fn) => fn();
export const setCaptureGuard = (g: Guard) => (guard = g);
/** Duration the HUD was hidden for the latest clean capture (ms). */
export let lastHideMs = 0;

/**
 * Primary display as a NativeImage at (up to) native resolution, plus its physical geometry,
 * with the JARVIS HUD hidden so the model sees only the real desktop.
 */
export function captureScreen(maxWidth = 1920, clean = true) {
  return rawCapture(maxWidth, clean);
}

/**
 * clean=true hides the HUD for the instant of the screen copy (precise tools: scan_ui, locate,
 * look_at_screen). clean=false (continuous vision stream) never touches the HUD: no flicker.
 */
async function rawCapture(maxWidth: number, clean: boolean) {
  const d = screen.getPrimaryDisplay();
  const physW = Math.round(d.size.width * d.scaleFactor);
  const physH = Math.round(d.size.height * d.scaleFactor);
  const width = Math.min(maxWidth, physW);
  const height = Math.round((width * physH) / physW);
  const origin = process.platform === 'win32' ? screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y }) : { x: d.bounds.x, y: d.bounds.y };
  let image: NativeImage;
  if (process.platform === 'win32') {
    const grab = () => gdiGrab(origin.x, origin.y, physW, physH);
    const t0 = performance.now();
    const read = clean ? guard(grab) : grab(); // only the BitBlt happens while the HUD is hidden
    if (clean) lastHideMs = Math.round(performance.now() - t0);
    image = read();
    if (width !== physW) image = image.resize({ width, height, quality: 'good' });
  } else {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
    const src = sources.find((s) => s.display_id === String(d.id)) ?? sources[0];
    if (!src) throw new Error('No screen source available');
    image = src.thumbnail;
  }
  if (process.platform !== 'win32') {
    // macOS/Linux: element boxes and the mouse use points (DIP), not pixels — report the geometry
    // in points so annotations and clicks line up on Retina screens.
    return { image, width, height, physW: d.size.width, physH: d.size.height, origin, scale: width / d.size.width };
  }
  return { image, width, height, physW, physH, origin, scale: width / physW };
}

let client: GoogleGenAI | null = null;
let clientKey = '';
function ai() {
  const key = getConfig().apiKey;
  if (!key) throw new Error('No Gemini API key configured');
  if (!client || key !== clientKey) {
    client = new GoogleGenAI({ apiKey: key });
    clientKey = key;
  }
  return client;
}

/** True while JARVIS runs on the local model: nothing may be sent to Google then. */
let offline = false;
export const isOffline = () => offline || !getConfig().apiKey;
export const setOffline = (on: boolean) => (offline = on);

/** Same job as locate(), done by the local vision model. Slower and less exact, so it's the last resort. */
async function locateLocal(description: string, jpegBase64?: string): Promise<Located> {
  if (!localInfo().model?.vision) return { found: false, reason: 'The local model cannot see images' };
  const data = jpegBase64 ?? (await captureScreen(1280)).image.toJPEG(85).toString('base64');
  const out = await localChat(`locate-${Date.now()}`, {
    messages: [{ role: 'user', content: `Screenshot of a Windows desktop. Find: "${description}". Give box_2d as [ymin, xmin, ymax, xmax] on a 0-1000 grid, tight around it. If it is not visible, found=false.`, images: [data] }],
    format: { type: 'object', properties: { found: { type: 'boolean' }, box_2d: { type: 'array', items: { type: 'integer' } }, label: { type: 'string' } }, required: ['found'] },
    temperature: 0,
    maxTokens: 120,
  });
  return toLocated(JSON.parse(out.text || '{}'));
}

export const visionModel = () => getConfig().visionModel;

export interface Located {
  found: boolean;
  /** Normalized 0-1000 box on the primary screen. */
  box?: { x: number; y: number; width: number; height: number };
  center?: { x: number; y: number };
  label?: string;
  reason?: string;
}

/**
 * Precise visual grounding: a Gemini model trained for detection finds the described UI target
 * on a full-resolution screenshot and returns its bounding box (0-1000 grid).
 */
export async function locate(description: string, jpegBase64?: string): Promise<Located> {
  if (isOffline()) return locateLocal(description, jpegBase64);
  const data = jpegBase64 ?? (await captureScreen()).image.toJPEG(88).toString('base64');
  const prompt =
    `This is a screenshot of a Windows desktop. Find this UI target: "${description}".\n` +
    'Return the single best match as box_2d [ymin, xmin, ymax, xmax] normalized to 0-1000, tight around the clickable element. ' +
    'If it is not visible on screen, return found=false and say why in reason.';
  const res = await ai().models.generateContent({
    model: visionModel(),
    contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData: { mimeType: 'image/jpeg', data } }] }],
    config: {
      temperature: 0,
      mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          found: { type: Type.BOOLEAN },
          box_2d: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          label: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
        required: ['found'],
      },
    },
  });
  const out = JSON.parse(res.text ?? '{}');
  return toLocated(out);
}

function toLocated(out: any): Located {
  const b: number[] | undefined = out.box_2d;
  if (!out.found || !Array.isArray(b) || b.length !== 4) return { found: false, reason: out.reason ?? 'Not found' };
  const [ymin, xmin, ymax, xmax] = b.map((v) => Math.max(0, Math.min(1000, v)));
  const box = { x: xmin, y: ymin, width: Math.max(1, xmax - xmin), height: Math.max(1, ymax - ymin) };
  return {
    found: true,
    box,
    center: { x: Math.round(xmin + box.width / 2), y: Math.round(ymin + box.height / 2) },
    label: out.label,
  };
}

/**
 * Models this API key can use, split by capability: Live (real-time voice, `bidiGenerateContent`)
 * and standard multimodal models (`generateContent`) for the screen locator. Also validates the key.
 */
export async function listModels(apiKey: string): Promise<ModelList> {
  if (!apiKey) throw new Error('Enter an API key first');
  const pager = await new GoogleGenAI({ apiKey }).models.list({ config: { pageSize: 200 } });
  const live: ModelInfo[] = [];
  const vision: ModelInfo[] = [];
  for await (const m of pager) {
    const id = (m.name ?? '').replace(/^models\//, '');
    if (!id.startsWith('gemini')) continue;
    const info = { id, name: m.displayName || id };
    const actions = m.supportedActions ?? [];
    if (actions.includes('bidiGenerateContent')) live.push(info);
    else if (actions.includes('generateContent') && !/embedding|tts|image-generation|aqa/i.test(id)) vision.push(info);
  }
  const byNewest = (a: ModelInfo, b: ModelInfo) => b.id.localeCompare(a.id, undefined, { numeric: true });
  return { live: live.sort(byNewest), vision: vision.sort(byNewest) };
}
