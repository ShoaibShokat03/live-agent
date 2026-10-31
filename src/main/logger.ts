/**
 * Persistent error/activity log: one file per day in %APPDATA%\jarvis-live\logs, kept 14 days.
 * Records failed tools (with arguments), session/connection errors, crashes, renderer errors.
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export type Level = 'error' | 'warn' | 'info';
export interface LogEntry { t: string; level: Level; src: string; msg: string; detail?: unknown }

export const logDir = () => path.join(app.getPath('userData'), 'logs');
const day = (d = new Date()) => d.toISOString().slice(0, 10);
const fileFor = (d: string) => path.join(logDir(), `jarvis-${d}.log`);

let ready = false;
function init() {
  if (ready) return;
  ready = true;
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    const cutoff = Date.now() - 14 * 86400_000;
    for (const f of fs.readdirSync(logDir())) {
      const m = f.match(/^jarvis-(\d{4}-\d{2}-\d{2})\.log$/);
      if (m && Date.parse(m[1]) < cutoff) fs.rmSync(path.join(logDir(), f), { force: true });
    }
  } catch {}
}

const clip = (v: unknown) => {
  try {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s && s.length > 2000 ? s.slice(0, 2000) + '…' : s;
  } catch {
    return String(v);
  }
};

export function log(level: Level, src: string, msg: string, detail?: unknown) {
  init();
  const entry: LogEntry = { t: new Date().toISOString(), level, src, msg: String(msg).slice(0, 1000), ...(detail !== undefined ? { detail: clip(detail) } : {}) };
  try {
    fs.appendFileSync(fileFor(day()), JSON.stringify(entry) + '\n');
  } catch {} // disk full: never let logging crash JARVIS
  if (level === 'error') console.error(`[${src}] ${msg}`);
}

export function readLogs(opts: { level?: 'error' | 'warn' | 'all'; limit?: number; date?: string } = {}) {
  init();
  const level = opts.level ?? 'error';
  const files = opts.date
    ? [fileFor(opts.date)]
    : fs.readdirSync(logDir()).filter((f) => f.endsWith('.log')).sort().reverse().slice(0, 3).map((f) => path.join(logDir(), f));
  const out: LogEntry[] = [];
  for (const f of files) {
    let lines: string[] = [];
    try {
      lines = fs.readFileSync(f, 'utf8').trim().split('\n').reverse();
    } catch {}
    for (const l of lines) {
      try {
        const e = JSON.parse(l) as LogEntry;
        if (level === 'all' || e.level === level || (level === 'warn' && e.level === 'error')) out.push(e);
      } catch {}
      if (out.length >= (opts.limit ?? 40)) return out;
    }
  }
  return out;
}

export function installCrashLogging() {
  process.on('uncaughtException', (e) => log('error', 'main', `Uncaught: ${e.message}`, e.stack));
  process.on('unhandledRejection', (e: any) => log('error', 'main', `Unhandled rejection: ${e?.message ?? e}`, e?.stack));
}
