/**
 * Reads the notifications Windows shows (WhatsApp, Teams, mail, calendar, Windows itself) from
 * Windows' own notification store, every 3 seconds. Nothing is sent anywhere: important ones are
 * spoken, the rest are kept quietly for when the user asks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { log } from './logger';
import { obj, type ToolContext, type ToolDef } from './tools/registry';

export interface Note {
  id: number;
  at: number;
  app: string;
  title: string;
  body: string;
  important: boolean;
}

const CHAT = /whatsapp|telegram|messenger|teams|slack|skype|signal|discord|viber|imo|phone ?link|your ?phone/i;
const URGENT = /\b(urgent|asap|emergency|important|call(ing)?|missed call|meeting|reminder|alarm|due|deadline|otp|security|battery|virus|threat)\b|ضروری|فوری|جلدی|کال|zaroori|jaldi|foran/i;
/** Noise nobody wants read out. */
const QUIET = /update available|ready to install|tips|get started|suggest|recommended|was blocked|sync/i;

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s: string) => s.replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m));

/** "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App" -> "WhatsApp". */
export function appName(id: string) {
  const known = id.match(CHAT)?.[0];
  if (known) return known.replace(/^./, (c) => c.toUpperCase()).replace('Whatsapp', 'WhatsApp');
  if (/chrome/i.test(id)) return 'Chrome';
  if (/msedge|edge/i.test(id)) return 'Edge';
  if (/outlook|mail/i.test(id)) return 'Mail';
  if (/calendar/i.test(id)) return 'Calendar';
  if (/defender|security/i.test(id)) return 'Windows Security';
  const exe = id.match(/([\w-]+)\.exe$/i)?.[1];
  if (exe) return exe;
  const pkg = id.split('!')[0].split('_')[0].split('.').pop() ?? '';
  return /^\{|notification/i.test(pkg) || !pkg ? 'An app' : pkg.replace(/Desktop$/, '');
}

export function parseToast(xml: string) {
  const texts = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => unxml(m[1]).trim()).filter(Boolean);
  return { title: texts[0] ?? '', body: texts.slice(1).join(' — '), call: /scenario="incomingCall"/.test(xml) };
}

export function isImportant(app: string, title: string, body: string, call = false) {
  if (call) return true;
  const all = `${title} ${body}`;
  if (QUIET.test(all)) return false;
  return CHAT.test(app) || URGENT.test(all);
}

const notes: Note[] = [];
const MAX = 60;
let lastId = -1;
let db: any = null;
let failed = false;

function open() {
  if (db || failed || process.platform !== 'win32') return db;
  const file = path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db');
  if (!fs.existsSync(file)) return (failed = true), null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
  } catch (e: any) {
    failed = true;
    log('warn', 'notify', `Cannot read notifications: ${e?.message ?? e}`);
  }
  return db;
}

function poll(ctx: ToolContext, mode: () => string) {
  const d = open();
  if (!d) return;
  try {
    if (lastId < 0) {
      lastId = Number(d.prepare('select max(Id) m from Notification').get()?.m ?? 0); // only what arrives from now on
      return;
    }
    const rows = d
      .prepare("select n.Id id, n.Payload payload, h.PrimaryId app from Notification n join NotificationHandler h on h.RecordId = n.HandlerId where n.Type = 'toast' and n.Id > ? order by n.Id")
      .all(lastId) as { id: number; payload: Uint8Array | string; app: string }[];
    for (const r of rows) {
      lastId = Math.max(lastId, Number(r.id));
      const xml = typeof r.payload === 'string' ? r.payload : Buffer.from(r.payload).toString('utf8');
      const { title, body, call } = parseToast(xml);
      if (!title && !body) continue;
      const app = appName(String(r.app));
      if (/jarvis|electron/i.test(app)) continue; // our own
      const n: Note = { id: Number(r.id), at: Date.now(), app, title, body, important: isImportant(app, title, body, call) };
      notes.push(n);
      if (notes.length > MAX) notes.shift();
      const m = mode();
      if (m !== 'off') ctx.emit('event', { type: 'notification', ...n, speak: m === 'all' || n.important });
    }
  } catch (e: any) {
    log('warn', 'notify', `Reading notifications failed: ${e?.message ?? e}`);
    try {
      db?.close();
    } catch {}
    db = null; // open it again next time
  }
}

export function startNotificationWatch(ctx: ToolContext, mode: () => string) {
  if (process.platform !== 'win32') return;
  poll(ctx, mode);
  setInterval(() => poll(ctx, mode), 3000);
}

const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s} seconds ago` : s < 3600 ? `${Math.round(s / 60)} minutes ago` : `${Math.round(s / 3600)} hours ago`;
};

export const notificationTools: ToolDef[] = [
  {
    name: 'read_notifications',
    description: 'Read the notifications that arrived on this PC (messages, calls, mail, reminders, Windows). Newest first.',
    parameters: obj({ only_important: { type: 'boolean', default: false }, count: { type: 'integer', default: 6, maximum: 20 } }, []),
    async run({ only_important, count }) {
      const list = notes.filter((n) => !only_important || n.important).slice(-(count ?? 6)).reverse();
      if (!list.length) return { notifications: [], note: failed ? 'Windows notifications cannot be read on this PC.' : 'No notifications since JARVIS started.' };
      return { notifications: list.map((n) => ({ app: n.app, from: n.title, text: n.body.slice(0, 200), when: ago(n.at), important: n.important })) };
    },
  },
];
