/**
 * JARVIS changing its own settings when the user asks. Everything harmless changes at once. Things
 * that make it less private or less careful need a click from the user, so text on a web page can
 * never talk it into them. The API key and "run without asking" are only in the Settings window.
 */
import fs from 'node:fs';
import os from 'node:os';
import type { AppConfig } from '../../shared/types';
import { getConfig, setConfig } from '../config';
import { deleteModel, detectLocal, downloadModel, downloadSize, localInfo } from '../local-model';
import { setPace } from '../native/win32';
import { obj, type ToolContext, type ToolDef } from './registry';

const MALE = ['Charon', 'Orus', 'Fenrir', 'Puck', 'Enceladus', 'Iapetus'];
const FEMALE = ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Callirrhoe', 'Despina'];
const CALM = 'Calm, confident and helpful.';

type Change = { patch: Partial<AppConfig>; say: string; ask?: string };

const flag = (v: string) => {
  if (/^(on|yes|true|enabled?|haan|chalu|1)$/i.test(v)) return true;
  if (/^(off|no|false|disabled?|nahi|band|0)$/i.test(v)) return false;
  throw new Error('Use on or off');
};

const pick = <T extends string>(v: string, map: Record<string, T>): T => {
  const k = Object.keys(map).find((x) => new RegExp(`\\b(${x})`, 'i').test(v));
  if (!k) throw new Error(`Choose one of: ${[...new Set(Object.values(map))].join(', ')}`);
  return map[k];
};

/** "faster", "slower", "70%", "1.2" -> a number in range; null = back to normal. */
export function amount(v: string, now: number, step: number, lo: number, hi: number): number | null {
  let n: number;
  if (/normal|default|reset/i.test(v)) return null;
  if (/fast|more|high|\bup\b|increase|tez|zyada/i.test(v)) n = now + step;
  else if (/slow|less|low|down|decrease|ahista|kam/i.test(v)) n = now - step;
  else n = parseFloat(v) / (v.includes('%') || parseFloat(v) > 5 ? 100 : 1);
  if (Number.isNaN(n)) throw new Error('Say faster, slower, more, less, or a number');
  return Math.round(Math.min(hi, Math.max(lo, n)) * 100) / 100;
}

const SETTINGS: Record<string, (v: string, c: AppConfig) => Change | Promise<Change>> = {
  engine(v, c) {
    const wanted = pick(v, { 'off|local': 'local', auto: 'auto', 'gemini|cloud|online|google': 'cloud' });
    if (wanted === 'cloud' && !c.apiKey) throw new Error('Gemini needs an API key first. Open my settings and paste one.');
    // "Use Gemini" keeps the local model as a safety net; strictly Gemini-only is a Settings choice.
    const engine = wanted === 'cloud' ? 'auto' : wanted;
    return {
      patch: { engine },
      say: engine === 'local' ? 'Offline only from now on. Nothing leaves this PC.' : 'I will use Gemini when online and the local model otherwise.',
      ask: c.engine === 'local' && engine !== 'local' && c.apiKey ? 'Leave offline-only mode? Your voice and, when needed, your screen will be sent to Google Gemini.' : undefined,
    };
  },
  async local_model(v) {
    const { models } = await detectLocal(true);
    if (!models.length) throw new Error('No local models are downloaded yet');
    if (/^(auto|best|smart|default)/i.test(v)) return { patch: { localModel: '' }, say: 'I will pick the best local model myself.' };
    const squeeze = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
    const smallest = [...models].sort((a, b) => a.size - b.size)[0];
    const m = /^(fast|small|light|quick)/i.test(v) ? smallest : models.find((x) => squeeze(x.name).includes(squeeze(v)));
    if (!m) throw new Error(`I don't have "${v}". Downloaded: ${models.map((x) => x.name).join(', ')}`);
    return { patch: { localModel: m.name }, say: `Switching to ${m.name}.${m.tools ? '' : ' It can chat, but it cannot control the PC.'}` };
  },
  gemini_model(v) {
    if (!/^gemini-[\w.-]+$/i.test(v)) throw new Error('Give the exact Gemini model name, like gemini-3.8-live');
    return { patch: { model: v.toLowerCase() }, say: `Gemini model set to ${v}.` };
  },
  persona(v) {
    const p = pick(v, { friday: 'friday', jarvis: 'jarvis' });
    return { patch: { persona: p, assistantName: p.toUpperCase(), gender: p === 'friday' ? 'female' : 'male', voice: p === 'friday' ? 'Kore' : 'Charon' }, say: `${p === 'friday' ? 'Friday' : 'Jarvis'} at your service.` };
  },
  name(v, c) {
    const n = v.replace(/[^\p{L}\p{N} .-]/gu, '').trim().slice(0, 24);
    if (n.length < 2) throw new Error('Give me a longer name');
    return { patch: { persona: 'custom', assistantName: n, personality: c.personality || CALM }, say: `From now on I am ${n}.` };
  },
  personality: (v, c) => ({ patch: { persona: 'custom', assistantName: c.assistantName, personality: v.slice(0, 400) }, say: 'Understood. I will be like that.' }),
  voice(v, c) {
    const named = [...MALE, ...FEMALE].find((x) => x.toLowerCase() === v.toLowerCase());
    const gender = named ? (FEMALE.includes(named) ? 'female' : 'male') : pick(v, { 'female|woman|girl|lady|aurat|larki': 'female', 'male|man|boy|mard|larka': 'male' });
    return { patch: { persona: 'custom', assistantName: c.assistantName, personality: c.personality || CALM, gender, voice: named ?? (gender === 'female' ? 'Kore' : 'Charon') }, say: 'How is this voice?' };
  },
  tone(v) {
    const t = pick(v, { 'formal|polite|respect|izzat': 'formal', 'casual|relax|dost|yaar|close friend': 'casual', 'friend|warm|normal|default': 'friendly' });
    return { patch: { tone: t }, say: { formal: 'Certainly. I will be more formal.', friendly: 'Sure, friendly it is.', casual: 'Cool, I will keep it relaxed.' }[t] };
  },
  humor(v) {
    const t = pick(v, { 'none|no|serious|stop|band': 'none', 'witty|funny|more|zyada|mazah|jokes': 'witty', 'light|little|thora|some|less|kam|normal': 'light' });
    return { patch: { humor: t }, say: { none: 'Understood. No jokes.', light: 'A little humour, then.', witty: 'Oh, this will be fun.' }[t] };
  },
  energy(v) {
    const t = pick(v, { 'lively|energ|excit|josh|active': 'lively', 'calm|quiet|slow|normal|sukoon': 'calm' });
    return { patch: { energy: t }, say: t === 'lively' ? 'Let us go!' : 'Calm and steady.' };
  },
  backstory: (v) => ({ patch: { backstory: v.slice(0, 400) }, say: 'Got it. That is who I am now.' }),
  call_me(v) {
    const t = v.replace(/[<>"\n]/g, '').trim().slice(0, 30);
    return { patch: { userTitle: t || 'sir' }, say: `Of course, ${t || 'sir'}.` };
  },
  speaking_speed: (v, c) => ({ patch: { speechRate: amount(v, c.speechRate, 0.2, 0.6, 1.8) ?? 1.08 }, say: 'Is this better?' }),
  reply_length(v) {
    const r = pick(v, { 'short|brief|kam': 'short', 'normal|medium|default': 'normal', 'detail|long|full|zyada': 'detailed' });
    return { patch: { replyLength: r }, say: { short: 'Short answers from now on.', normal: 'Normal answers from now on.', detailed: 'I will explain more fully from now on.' }[r] };
  },
  creativity(v, c) {
    const n = amount(v, c.creativity ?? 0.2, 0.25, 0, 1.2);
    return { patch: { creativity: n }, say: n === null ? 'Creativity is back to normal.' : `Creativity set to ${Math.round(n * 100)} percent.` };
  },
  thinking: (v) => ({ patch: { thinking: flag(v) }, say: flag(v) ? 'I will think longer before answering. That is slower on this PC.' : 'Quick answers, no long thinking.' }),
  context_size(v, c) {
    const n = /more|big|increase|double|long/i.test(v) ? c.contextSize * 2 : /less|small|decrease|half/i.test(v) ? c.contextSize / 2 : /normal|default/i.test(v) ? 4096 : parseInt(v.replace(/k$/i, '000').replace(/\D/g, ''), 10);
    if (!n) throw new Error('Say more, less, or a number like 8192');
    const top = os.totalmem() > 14e9 ? 32768 : 8192; // more would not fit next to the model
    const size = [4096, 8192, 16384, 32768].filter((x) => x <= top).reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
    return { patch: { contextSize: size }, say: `I can now keep ${size} tokens in mind.${size > 4096 ? ' That needs more memory.' : ''}` };
  },
  cursor_speed(v) {
    const s = pick(v, { 'slow|ahista': 'slow', 'instant|jump': 'instant', 'fast|tez|quick': 'fast', 'normal|default': 'normal' });
    return { patch: { cursorSpeed: s }, say: `Cursor speed is ${s}.` };
  },
  review_pause: (v) => ({ patch: { reviewPause: flag(v) }, say: flag(v) ? 'I will pause before risky clicks.' : 'No more pauses before risky clicks.', ask: flag(v) ? undefined : 'Stop pausing before clicks that send, post or delete?' }),
  wake_word: (v) => ({ patch: { wakeWord: flag(v) }, say: flag(v) ? 'Say my name any time to wake me.' : 'I will no longer listen for my name.' }),
};

function current() {
  const c = getConfig(), i = localInfo();
  return {
    engine: { auto: 'automatic', cloud: 'gemini only', local: 'offline only' }[c.engine],
    local_model: c.localModel || `automatic (${i.model?.name ?? 'none found'})`,
    downloaded_models: i.models.map((m) => m.name),
    gemini_model: c.model,
    gemini_key_saved: !!c.apiKey,
    name: c.assistantName,
    persona: c.persona,
    personality: c.personality || undefined,
    tone: c.tone,
    humor: c.humor,
    energy: c.energy,
    backstory: c.backstory || undefined,
    voice: c.gender,
    call_me: c.userTitle,
    speaking_speed: c.speechRate,
    reply_length: c.replyLength,
    creativity: c.creativity ?? 'normal',
    thinking: c.thinking,
    context_size: c.contextSize,
    cursor_speed: c.cursorSpeed,
    review_pause: c.reviewPause,
    wake_word: c.wakeWord,
  };
}

async function approve(ctx: ToolContext, title: string, detail: string) {
  if (!(await ctx.ask(title, detail))) throw new Error('The user said no, so nothing changed.');
}

export const agentSettingsTools: ToolDef[] = [
  {
    name: 'my_settings',
    description:
      'Read or change YOUR OWN settings when the user asks ("switch to offline mode", "use the fast model", "talk slower", "call me boss", "be FRIDAY", "use a female voice", "give longer answers", "move the cursor slower"). ' +
      'Without setting: returns all current values. value may be relative, like "faster". Takes effect immediately.',
    parameters: obj({ setting: { type: 'string', enum: Object.keys(SETTINGS) }, value: { type: 'string', description: 'New value; leave out to read' } }),
    timeoutMs: 75000,
    async run({ setting, value }, ctx) {
      const now = current() as Record<string, unknown>;
      if (!setting) return now;
      if (value === undefined || value === '') return { [setting]: now[setting] };
      const before = getConfig();
      const ch = await SETTINGS[setting](String(value).trim(), before);
      if (ch.ask) await approve(ctx, 'Change a setting', ch.ask);
      const keys = (Object.keys(ch.patch) as (keyof AppConfig)[]).filter((k) => before[k] !== ch.patch[k]);
      setPace(setConfig(ch.patch).cursorSpeed);
      ctx.emit('event', { type: 'settings', keys });
      return { setting, now: (current() as Record<string, unknown>)[setting], say: ch.say };
    },
  },
  {
    name: 'local_models',
    description:
      'Manage the AI models on this PC: list them, download a new one from the Ollama library (e.g. "qwen3:4b"), or delete one. The user approves downloads and deletions. To switch model use my_settings local_model.',
    parameters: obj({ action: { type: 'string', enum: ['list', 'download', 'delete'], default: 'list' }, name: { type: 'string', description: 'Model name, e.g. gemma4:e2b' } }),
    timeoutMs: 90000,
    async run({ action, name }, ctx) {
      const info = await detectLocal(true);
      if (action === 'list') return { in_use: info.model?.name, models: info.models.map((m) => ({ name: m.name, gb: +(m.size / 1e9).toFixed(1), controls_pc: m.tools, hears: m.audio, sees: m.vision })) };
      const model = String(name ?? '').trim().toLowerCase();
      if (!/^[a-z0-9][\w.-]*(\/[\w.-]+)?(:[\w.-]+)?$/.test(model)) throw new Error('Give a model name like gemma4:e2b');
      if (action === 'delete') {
        const m = info.models.find((x) => x.name === model || x.name === `${model}:latest`);
        if (!m) throw new Error(`${model} is not downloaded`);
        await approve(ctx, 'Delete a model', `Delete ${m.name} (${(m.size / 1e9).toFixed(1)} GB) from this PC? You would have to download it again.`);
        await deleteModel(m.name);
        return { deleted: m.name };
      }
      const size = await downloadSize(model);
      const disk = fs.statfsSync(os.homedir());
      const free = disk.bavail * disk.bsize;
      if (size + 3e9 > free) throw new Error(`${model} needs ${(size / 1e9).toFixed(1)} GB but only ${(free / 1e9).toFixed(1)} GB is free`);
      const tight = size > os.totalmem() * 0.95 ? ' It is probably too big for this PC to run.' : '';
      await approve(ctx, 'Download a model', `Download ${model} (${(size / 1e9).toFixed(1)} GB) from the Ollama library?${tight}`);
      downloadModel(model, (pct, done, error) => ctx.emit('event', { type: 'model-download', name: model, pct, done, error }));
      return { downloading: model, gb: +(size / 1e9).toFixed(1), note: 'Runs in the background. The user is told when it is ready.' };
    },
  },
];
