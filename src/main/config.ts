import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../shared/types';

// Tests use their own profile, so they never touch the user's settings or memories.
app.setPath('userData', process.env.JARVIS_USER_DATA || path.join(app.getPath('appData'), 'jarvis-live'));

const envPath = path.join(app.getAppPath(), '.env');
if (fs.existsSync(envPath)) process.loadEnvFile(envPath);

const file = () => path.join(app.getPath('userData'), 'config.json');

export const DEFAULTS = { model: 'gemini-3.8-live', visionModel: 'gemini-3.8-flash', voice: 'Charon', userTitle: 'sir' };

/** On disk the API key is encrypted with Windows data protection (only this user can read it). */
type Stored = Omit<Partial<AppConfig>, 'apiKey'> & { apiKey?: string; apiKeyEnc?: string };

let cache: AppConfig | null = null;

/** Set when a saved key exists but can't be decrypted, so the UI can say so instead of "no key". */
let keyIssue = '';

function decryptKey(s: Stored): string {
  if (s.apiKeyEnc) {
    try {
      return safeStorage.decryptString(Buffer.from(s.apiKeyEnc, 'base64'));
    } catch {
      keyIssue = "Your saved API key couldn't be unlocked (the system key store changed, e.g. while the disk was full). Please paste it again.";
    }
  }
  return s.apiKey ?? ''; // legacy / fallback plain-text key
}

/** Encrypt and prove it decrypts before trusting it; otherwise keep a working copy. */
function protectKey(apiKey: string): Pick<Stored, 'apiKey' | 'apiKeyEnc'> {
  if (!apiKey || !safeStorage.isEncryptionAvailable()) return { apiKey };
  try {
    const enc = safeStorage.encryptString(apiKey);
    if (safeStorage.decryptString(enc) === apiKey) return { apiKeyEnc: enc.toString('base64') };
  } catch {}
  return { apiKey };
}

/** Values saved from the Settings form win over .env defaults. */
export function getConfig(): AppConfig {
  if (cache) return cache;
  let saved: Stored = {};
  try {
    saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {}
  const env = process.env;
  cache = {
    apiKey: decryptKey(saved) || env.GEMINI_API_KEY || '',
    model: saved.model || env.GEMINI_MODEL || DEFAULTS.model,
    visionModel: saved.visionModel || env.GEMINI_VISION_MODEL || DEFAULTS.visionModel,
    voice: saved.voice || env.GEMINI_VOICE || DEFAULTS.voice,
    userTitle: saved.userTitle || env.USER_TITLE || DEFAULTS.userTitle,
    autoApprove: saved.autoApprove ?? env.AUTO_APPROVE === 'true',
    memories: saved.memories,
    creativity: saved.creativity ?? null,
    speechRate: saved.speechRate ?? 1.08,
    replyLength: saved.replyLength ?? 'short',
    thinking: saved.thinking ?? false,
    contextSize: saved.contextSize ?? 4096,
    persona: saved.persona ?? 'jarvis',
    assistantName: saved.assistantName || (saved.persona === 'friday' ? 'FRIDAY' : 'JARVIS'),
    gender: saved.gender ?? (saved.persona === 'friday' ? 'female' : 'male'),
    personality: saved.personality ?? '',
    engine: saved.engine ?? 'auto',
    localModel: saved.localModel ?? '',
    cursorSpeed: saved.cursorSpeed ?? 'normal',
    reviewPause: saved.reviewPause ?? true,
    wakeWord: saved.wakeWord ?? true,
    startWithWindows: saved.startWithWindows ?? true,
    keepRunning: saved.keepRunning ?? true,
    notifications: saved.notifications ?? 'important',
    watchScreen: saved.watchScreen ?? true,
    tone: saved.tone ?? 'friendly',
    humor: saved.humor ?? 'light',
    energy: saved.energy ?? 'calm',
    backstory: saved.backstory ?? '',
    keyIssue: keyIssue || undefined,
  };
  return cache;
}

export function setConfig(patch: Partial<AppConfig>): AppConfig {
  if (patch.apiKey) keyIssue = '';
  const next: AppConfig = { ...getConfig(), ...patch, keyIssue: keyIssue || undefined };
  const { apiKey, keyIssue: _ki, ...rest } = next;
  const stored: Stored = { ...rest, ...protectKey(apiKey) };
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    // Write to a temp file then rename: a full disk can never leave a truncated config behind.
    const tmp = file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(stored, null, 2));
    fs.renameSync(tmp, file());
  } catch (e: any) {
    if (e?.code === 'ENOSPC') throw new Error('The disk is full, so settings could not be saved. Free up some space and try again.');
    throw e;
  }
  return (cache = next); // only what really reached the disk counts as saved
}
