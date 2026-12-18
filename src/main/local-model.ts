/**
 * Local AI through Ollama, with nothing to configure: finds the server (starting it when it is
 * installed but not running), reads what each downloaded model can do, and picks the best one.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LocalChatRequest, LocalChatResult, LocalInfo, LocalModel } from '../shared/types';
import { getConfig } from './config';
import { log } from './logger';

function baseUrl() {
  const raw = (process.env.OLLAMA_HOST || '').trim();
  if (!raw) return 'http://127.0.0.1:11434';
  const u = new URL(/^https?:/i.test(raw) ? raw : `http://${raw}`);
  if (u.hostname === '0.0.0.0') u.hostname = '127.0.0.1'; // "listen on everything" isn't an address to call
  if (!u.port && u.protocol === 'http:') u.port = '11434';
  return u.origin;
}

const get = async (p: string, ms: number) => {
  const r = await fetch(baseUrl() + p, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
  return r.json() as any;
};

function ollamaExe(): string | null {
  const names =
    process.platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe'),
          path.join(process.env.ProgramFiles ?? '', 'Ollama', 'ollama.exe'),
          ...(process.env.PATH ?? '').split(';').filter(Boolean).map((d) => path.join(d, 'ollama.exe')),
        ]
      : ['/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', '/usr/bin/ollama', '/Applications/Ollama.app/Contents/Resources/ollama'];
  return names.find((f) => path.isAbsolute(f) && fs.existsSync(f)) ?? null;
}

let starting: Promise<boolean> | null = null;
function startServer(exe: string): Promise<boolean> {
  return (starting ??= (async () => {
    const p = spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
    p.on('error', (e) => log('warn', 'local', `Could not start Ollama: ${e.message}`));
    p.unref();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 400));
      if (await get('/api/version', 1500).then(() => true, () => false)) return true;
    }
    return false;
  })().finally(() => (starting = null)));
}

const known = new Map<string, LocalModel>(); // digest -> abilities (they never change for a digest)

async function describe(m: any): Promise<LocalModel | null> {
  const hit = known.get(m.digest);
  if (hit) return { ...hit, name: m.name };
  const r = await fetch(`${baseUrl()}/api/show`, { method: 'POST', body: JSON.stringify({ model: m.name }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) return null;
  const caps: string[] = ((await r.json()) as any).capabilities ?? [];
  if (!caps.includes('completion')) return null; // embedding models etc.
  const info: LocalModel = { name: m.name, size: m.size ?? 0, tools: caps.includes('tools'), vision: caps.includes('vision'), audio: caps.includes('audio'), thinking: caps.includes('thinking') };
  known.set(m.digest, info);
  return info;
}

/** Best model this PC can hold: able to act first, then to hear and see, then a sensible size. */
export function pickModel(models: LocalModel[], totalMem: number, wanted = ''): LocalModel | null {
  const forced = models.find((m) => m.name === wanted);
  if (forced) return forced;
  const fits = models.filter((m) => m.size < totalMem);
  const score = (m: LocalModel) => (m.tools ? 8 : 0) + (m.audio ? 3 : 0) + (m.vision ? 2 : 0);
  const roomy = totalMem > 20e9;
  return [...fits].sort((a, b) => score(b) - score(a) || (roomy ? b.size - a.size : a.size - b.size))[0] ?? null;
}

let last: LocalInfo = { available: false, reason: 'not checked', model: null, models: [] };
export const localInfo = () => last;

export async function detectLocal(start = true): Promise<LocalInfo> {
  try {
    let tags = await get('/api/tags', 2500).catch(() => null);
    if (!tags) {
      const exe = ollamaExe();
      if (!exe) return (last = { available: false, reason: 'Ollama is not installed', model: null, models: [] });
      if (!start || !(await startServer(exe))) return (last = { available: false, reason: 'Ollama is not running', model: null, models: [] });
      tags = await get('/api/tags', 5000);
    }
    const models = (await Promise.all((tags.models ?? []).map((m: any) => describe(m).catch(() => null)))).filter((m): m is LocalModel => !!m);
    const model = pickModel(models, os.totalmem(), getConfig().localModel);
    return (last = { available: !!model, reason: model ? '' : 'No local model is downloaded yet (try: ollama pull gemma4:e2b)', model, models });
  } catch (e: any) {
    return (last = { available: false, reason: e?.message ?? String(e), model: null, models: [] });
  }
}

const running = new Map<string, AbortController>();

/** Ollama sometimes stops answering until it is restarted. Its tray app starts the server again at once. */
const STALL_MS = 120_000;
let restartedAt = 0;
function restartServer() {
  if (process.platform !== 'win32' || Date.now() - restartedAt < 180_000) return;
  restartedAt = Date.now();
  log('warn', 'local', 'The local model stopped answering; restarting Ollama');
  spawn('taskkill', ['/f', '/im', 'ollama.exe'], { windowsHide: true, stdio: 'ignore' });
}
export const abortChat = (id: string) => running.get(id)?.abort();

/** One streamed chat request. onText gets each piece of the answer as it is written. */
export async function localChat(id: string, req: LocalChatRequest, onText: (t: string) => void = () => {}, onCall: (c: LocalChatResult['calls'][number]) => void = () => {}): Promise<LocalChatResult> {
  const m = last.model ?? (await detectLocal()).model;
  if (!m) throw new Error(`No local model: ${last.reason}`);
  const ac = new AbortController();
  running.set(id, ac);
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      ac.abort();
      restartServer();
    }, STALL_MS);
  };
  watch();
  try {
    const res = await fetch(`${baseUrl()}/api/chat`, {
      method: 'POST',
      signal: ac.signal,
      body: JSON.stringify({
        model: m.name,
        messages: req.messages,
        ...(req.tools?.length && m.tools ? { tools: req.tools } : {}),
        ...(m.thinking ? { think: !!req.think && getConfig().thinking } : {}),
        ...(req.format ? { format: req.format } : {}),
        stream: true,
        keep_alive: '30m',
        options: { num_ctx: getConfig().contextSize, temperature: req.temperature ?? getConfig().creativity ?? 0.2, num_predict: req.maxTokens ?? (getConfig().thinking ? 1500 : getConfig().replyLength === 'detailed' ? 900 : 400) },
      }),
    });
    if (!res.ok || !res.body) throw new Error(`Local model error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const out: LocalChatResult = { text: '', calls: [], promptTokens: 0 };
    const dec = new TextDecoder();
    let buf = '';
    const line = (s: string) => {
      if (!s.trim()) return;
      const j = JSON.parse(s);
      if (j.error) throw new Error(String(j.error));
      if (j.message?.content) {
        out.text += j.message.content;
        onText(j.message.content);
      }
      for (const c of j.message?.tool_calls ?? []) if (c.function?.name) {
        out.calls.push({ name: c.function.name, args: c.function.arguments ?? {} });
        onCall(out.calls.at(-1)!); // it can start while the model writes the next one
      }
      if (j.done && !id.startsWith('warm')) log('info', 'local', `Read ${j.prompt_eval_count ?? 0} words in ${Math.round((j.prompt_eval_duration ?? 0) / 1e6)} ms, wrote ${j.eval_count ?? 0} in ${Math.round((j.eval_duration ?? 0) / 1e6)} ms`);
      if (j.done) out.promptTokens = (j.prompt_eval_count ?? 0) + (j.eval_count ?? 0);
    };
    for await (const chunk of res.body as any) {
      watch(); // still writing
      buf += dec.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        line(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    line(buf);
    return out;
  } catch (e: any) {
    if (stalled) throw new Error('The local model got stuck, so I restarted it. Please ask again.');
    if (ac.signal.aborted) return { text: '', calls: [], promptTokens: 0, aborted: true };
    throw e;
  } finally {
    clearTimeout(timer);
    running.delete(id);
  }
}

/** Size of a model in the Ollama library, in bytes. */
export async function downloadSize(name: string): Promise<number> {
  const [repo, tag = 'latest'] = name.split(':');
  const r = await fetch(`https://registry.ollama.ai/v2/${repo.includes('/') ? repo : `library/${repo}`}/manifests/${tag}`, { signal: AbortSignal.timeout(20000) });
  if (r.status === 404) throw new Error(`The Ollama library has no model called ${name}`);
  if (!r.ok) throw new Error(`The Ollama library answered ${r.status}`);
  const m: any = await r.json();
  return (m.layers ?? []).reduce((n: number, l: any) => n + (l.size ?? 0), 0);
}

const downloading = new Set<string>();
export async function downloadModel(name: string, report: (pct: number, done?: boolean, error?: string) => void) {
  if (downloading.has(name)) return;
  downloading.add(name);
  try {
    const r = await fetch(`${baseUrl()}/api/pull`, { method: 'POST', body: JSON.stringify({ model: name }) });
    if (!r.ok || !r.body) throw new Error(`Ollama answered ${r.status}`);
    const dec = new TextDecoder();
    let buf = '', last = -1;
    for await (const c of r.body as any) {
      buf += dec.decode(c, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const l of lines.filter((x) => x.trim())) {
        const j = JSON.parse(l);
        if (j.error) throw new Error(j.error);
        const pct = j.total > 50e6 ? Math.floor(((j.completed ?? 0) / j.total) * 100) : last;
        if (pct >= last + 10) report((last = pct));
      }
    }
    await detectLocal(true);
    report(100, true);
  } catch (e: any) {
    report(0, true, e?.message ?? String(e));
  } finally {
    downloading.delete(name);
  }
}

export async function deleteModel(name: string) {
  const r = await fetch(`${baseUrl()}/api/delete`, { method: 'DELETE', body: JSON.stringify({ model: name }) });
  if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
  await detectLocal(true);
}

/** Can Google be reached at all? Any answer counts. Being offline fails at once; the long limit is for slow links. */
export const isOnline = () => fetch('https://generativelanguage.googleapis.com/', { method: 'HEAD', signal: AbortSignal.timeout(12000) }).then(() => true, () => false);