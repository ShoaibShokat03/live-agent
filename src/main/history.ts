/**
 * Conversation memory across reconnects and restarts: each finished turn (what the user said,
 * what JARVIS answered, which tools it used) is appended here and replayed into the system
 * prompt on every (re)connect, so JARVIS keeps the thread.
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { isSecret } from '../shared/facts';
import { toUrduScript } from '../shared/urdu-script';
import type { MemoryHit } from '../shared/types';

export interface Turn { at: number; user: string; ai: string; tools: string[] }

const MAX_TURNS = 1000;
const file = () => path.join(app.getPath('userData'), 'history.json');
let turns: Turn[] | null = null;

function load(): Turn[] {
  if (turns) return turns;
  try {
    // Older conversations were saved with Urdu in Hindi letters; replaying those would bring Hindi back.
    turns = (JSON.parse(fs.readFileSync(file(), 'utf8')) as Turn[]).map((t) => ({ ...t, user: toUrduScript(t.user), ai: toUrduScript(t.ai) }));
  } catch {
    turns = [];
  }
  return turns!;
}

export function addTurn(t: Turn) {
  const list = load();
  const safe = (s: string) => (isSecret(s) ? '(something private, not kept)' : s);
  list.push({ ...t, user: safe(t.user.slice(0, 1500)), ai: safe(t.ai.slice(0, 2000)), tools: t.tools.slice(0, 20) });
  turns = list.slice(-MAX_TURNS);
  try {
    fs.writeFileSync(file() + '.tmp', JSON.stringify(turns));
    fs.renameSync(file() + '.tmp', file());
  } catch {} // disk full: keep in memory for this session
}

export function recentTurns(n = 14) {
  return load().slice(-n);
}

/** Past exchanges that share the important words of a question, most relevant first. */
export function searchTurns(query: string[], wordsOf: (t: string) => string[], limit: number): MemoryHit[] {
  if (!query.length || limit < 1) return [];
  return load()
    .map((t, i) => {
      const bag = new Set(wordsOf(`${t.user} ${t.ai}`));
      return { t, i, s: query.filter((w) => bag.has(w)).length / query.length };
    })
    .filter((r) => r.s >= 0.5 && r.t.user)
    .sort((a, b) => b.s - a.s || b.i - a.i)
    .slice(0, limit)
    .map(({ t }) => ({ from: 'conversation' as const, at: new Date(t.at).toISOString(), text: `The user said: "${t.user.slice(0, 200)}". You answered: "${t.ai.slice(0, 200)}"` }));
}

export function clearHistory() {
  turns = [];
  try {
    fs.rmSync(file(), { force: true });
  } catch {}
}
