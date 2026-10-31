/**
 * Conversation memory across reconnects and restarts: each finished turn (what the user said,
 * what JARVIS answered, which tools it used) is appended here and replayed into the system
 * prompt on every (re)connect, so JARVIS keeps the thread.
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface Turn { at: number; user: string; ai: string; tools: string[] }

const MAX_TURNS = 150;
const file = () => path.join(app.getPath('userData'), 'history.json');
let turns: Turn[] | null = null;

function load(): Turn[] {
  if (turns) return turns;
  try {
    turns = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    turns = [];
  }
  return turns!;
}

export function addTurn(t: Turn) {
  const list = load();
  list.push({ ...t, user: t.user.slice(0, 1500), ai: t.ai.slice(0, 2000), tools: t.tools.slice(0, 20) });
  turns = list.slice(-MAX_TURNS);
  try {
    fs.writeFileSync(file() + '.tmp', JSON.stringify(turns));
    fs.renameSync(file() + '.tmp', file());
  } catch {} // disk full: keep in memory for this session
}

export function recentTurns(n = 14) {
  return load().slice(-n);
}

export function clearHistory() {
  turns = [];
  try {
    fs.rmSync(file(), { force: true });
  } catch {}
}
