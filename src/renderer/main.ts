import { toUrduScript, wantsHindi } from '../shared/urdu-script';
import type { AppConfig, AppEvent, LocalInfo } from '../shared/types';
import { $, h, hud } from './bridge';
import { initHitTest } from './hud/hit';
import { hydrateIcons } from './hud/icons';
import { openSettings, type SettingsPage } from './hud/settings';
import { Orb, type OrbState } from './hud/orb';
import { clearDrawings, confirmAction, denyOpenConfirm, draw, logEnd, logStart, agentPointer, markRegion, review, rippleAt, scanFx, subtitle, subtitleNewUserTurn, subtitleTurnEnd, toast, typingFx } from './hud/overlays';
import { closeAllPanels, initPanels } from './hud/panels';
import { accentColor } from './hud/theme';
import { bufToB64, Mic, Player } from './live/audio';
import { WakeWord } from './live/wake';
import { Perception } from './live/perception';
import { perceptionTools } from './tools/perception-tools';
import { layoutTools, restoreHudLayout } from './tools/layout-tools';
import { persona, systemPrompt } from './live/prompt';
import { LocalClient } from './live/local';
import { LiveClient, type AssistantClient, type LiveCallbacks, type LiveState } from './live/session';
import { Dispatcher, question } from './tools/dispatcher';
import { quickCommand } from './live/quick';
import { planFor, routines } from './live/plan';
import { toDeclarations } from './tools/gemini-schema';
import { uiTools, type HudControls } from './tools/ui-tools';

const IDLE_MIC_TIMEOUT = 5 * 60_000; // auto-sleep the mic after 5 min of silence (saves tokens)

let cfg: AppConfig;
let keys = { mic: '', hud: '', vision: '' };
let client: AssistantClient | null = null;
/** Set while the assistant runs on this PC instead of Gemini. */
let local: LocalClient | null = null;
/** Gemini refused the key/account: don't hop back to it until settings change. */
let cloudRejected = false;
let drops = 0;
let liveState: LiveState = 'closed';
let busy = false;
let thinking = false;
let visionTimer = 0;
let lastSpeech = Date.now();
let userSpokeAt = 0;
let awaitingFirstAudio = false;

const player = new Player();
const perception = new Perception({
  sendFrame: (b64) => client?.sendImage(b64),
  onRecognized: (name) => {
    toast('Identity confirmed', name, 'success', 4);
    if (local) return local.announce(`Hello ${name}.`);
    client?.sendText(`[SYSTEM EVENT] The camera just recognized ${name}. Greet them briefly by name if it fits the moment; otherwise stay silent.`);
  },
  onSpeaker: (m) => {
    learnVoiceFromFace(m);
    $('#speaker').textContent = m.name ? m.name : m.sex ? `${m.sex} voice` : 'unknown';
    $('#speaker').title = m.candidates.map((c) => `${c.name} ${c.score}`).join(', ');
  },
  onCameraChange: (on) => setFlag('btn-camera', on),
});
const speaking = () => player.speaking || !!local?.speaker.speaking;
/** live = audio goes to the assistant. When not live but wake-on-name is on, only Vosk hears it. */
let live = false;
const wake = new WakeWord((heard, recent) => {
  if (live) return void local?.interrupt(); // said the name while the offline assistant was talking
  toast(`${persona(cfg).name} online`, `Heard "${heard}"`, 'success', 2);
  setMic(true).then(() => recent.forEach((c) => client?.sendAudio(bufToB64(c.buffer as ArrayBuffer), c, loudness(c))));
});
const loudness = (pcm: Int16Array) => Math.sqrt(pcm.reduce((n, s) => n + (s / 32768) ** 2, 0) / pcm.length);
/** Tests feed recordings instead of the room. */
let micMuted = false;
const mic = new Mic((b64, pcm, rms) => {
  if (micMuted) return;
  if (live) {
    client?.sendAudio(b64, pcm, rms);
    if (local?.speaker.speaking) wake.feed(pcm);
    perception.speech.push(pcm, rms, speaking());
  } else if (!speaking()) wake.feed(pcm); // asleep: don't be woken by our own voice
});

const wakeEnabled = () => cfg?.wakeWord !== false;
/** Start local wake listening (mic open, nothing sent anywhere). */
async function sleepListen() {
  if (!wakeEnabled()) return;
  try {
    await wake.init([persona(cfg).name, cfg.persona === 'jarvis' ? 'jarvis' : cfg.persona === 'friday' ? 'friday' : '']);
    if (!mic.active) await mic.start();
  } catch (e: any) {
    hud.log('warn', 'wake', `Wake word unavailable: ${e?.message ?? e}`);
  }
}

// ---------------- HUD state ----------------
function setFlag(id: string, on: boolean) {
  $(`#${id}`).classList.toggle('on', on);
}

const controls: HudControls = {
  setMini: (on) => document.body.classList.toggle('mini', on),
  setLog: (on) => document.body.classList.toggle('log-hidden', !on),
  setTheme: (c) => document.documentElement.style.setProperty('--accent', accentColor(c)!),
  setVision: (on) => setVision(on),
  hide: () => hud.hide(),
  shutdown: () => shutdownAfterSpeech(),
  restart: () => shutdownAfterSpeech(true),
  sleep: () => setMic(false),
};

/** Quit once JARVIS has finished saying goodbye (max 8 s), so the reply isn't cut off. */
function shutdownAfterSpeech(restart = false) {
  toast(restart ? 'Restarting' : 'Shutting down', restart ? 'Back in a moment.' : 'Goodbye.', 'warning', 8);
  const t0 = Date.now();
  let quietSince = 0;
  const tick = setInterval(() => {
    const now = Date.now();
    quietSince = speaking() ? 0 : quietSince || now;
    if ((now - t0 > 1500 && quietSince && now - quietSince > 700) || now - t0 > 8000) {
      clearInterval(tick);
      restart ? hud.restart() : hud.quit();
    }
  }, 100);
}

function orbState(): OrbState {
  if (liveState === 'error') return 'error';
  if (liveState !== 'live') return 'offline';
  if (busy || thinking) return 'thinking';
  if (speaking()) return 'speaking';
  if (live) return 'listening';
  return 'idle';
}

function statusText(): string {
  switch (liveState) {
    case 'live':
      return busy ? 'Working' : thinking ? 'Thinking' : speaking() ? 'Speaking' : live ? 'Listening' : mic.active ? `Say "${persona(cfg).name}"` : 'Mic off';
    case 'connecting': return local ? 'Loading model' : 'Connecting';
    case 'reconnecting': return 'Reconnecting';
    case 'error': return 'Problem';
    default: return 'Offline';
  }
}

// ---------------- Mic / vision ----------------
async function setMic(on: boolean) {
  if (on === live) return;
  if (on) {
    try {
      if (!mic.active) await mic.start();
      live = true;
      lastSpeech = Date.now();
      if (player.ctx.state === 'suspended') player.ctx.resume();
    } catch (e: any) {
      toast('Microphone unavailable', e?.message ?? String(e), 'error');
    }
  } else {
    live = false;
    client?.endAudio();
    if (wakeEnabled()) sleepListen();
    else mic.stop();
  }
  setFlag('btn-mic', live);
}

/** Sends the screen to Gemini; unchanged frames are skipped unless force is set. */
async function pushFrame(force = false) {
  if (!client?.isLive || local) return;
  try {
    const f = await hud.screenFrame(force);
    if (f) client.sendImage(f.data, f.mimeType);
  } catch {}
}

/** Offline, the screen is watched on this PC: what opens, switches and pops up, and a fresh look when asked. */
async function setWatch(on: boolean) {
  cfg = await hud.setConfig({ watchScreen: on });
  setFlag('btn-vision', on);
  toast(on ? 'Watching your screen' : 'Stopped watching your screen', on ? 'I keep track of what opens, switches and pops up, and look when you ask about the screen. Nothing leaves this PC.' : 'I only look when a task needs it.', 'info', 5);
}

async function setVision(on: boolean) {
  clearInterval(visionTimer);
  visionTimer = 0;
  if (local) return void (on !== (cfg.watchScreen !== false) && setWatch(on));
  if (on) {
    pushFrame(true);
    visionTimer = window.setInterval(pushFrame, 1000);
    toast('Vision online', 'Streaming your screen to JARVIS at 1 fps', 'info', 3);
  }
  setFlag('btn-vision', on);
}

// ---------------- Session ----------------
/** Offline when the user chose it, or when Gemini can't be used right now. */
async function pickEngine(): Promise<LocalInfo | null> {
  if (cfg.engine === 'cloud') return null;
  const cloudOk = cfg.engine === 'auto' && !!cfg.apiKey && !cloudRejected && (await hud.online());
  if (cloudOk) return null;
  const info = await hud.local.detect(true);
  if (info.available) return info;
  hud.log('warn', 'local', info.reason);
  if (cfg.engine === 'local') toast('Offline mode unavailable', info.reason, 'error', 12);
  return null;
}

let fallingBack = false;
/** Gemini dropped out: carry on with the local model if there is one. */
async function fallBack(why: string) {
  if (cfg.engine !== 'auto' || local || fallingBack) return;
  fallingBack = true;
  try {
    const info = await hud.local.detect(true);
    if (!info.available) return;
    toast('Switching to offline mode', why, 'warning', 8);
    await startSession(info);
  } finally {
    fallingBack = false;
  }
}

/** Back online: return to Gemini, but never in the middle of something. */
async function comeBack() {
  if (!local || cfg.engine !== 'auto' || !cfg.apiKey || cloudRejected || busy || thinking || speaking()) return;
  if (await hud.online()) {
    toast('Back online', 'Reconnecting to Gemini', 'success', 4);
    await startSession(null);
  }
}

let stoppedAt = 0;
let hushed = false;
/** A fresh instruction lifts STOP / hands the mouse back to JARVIS. */
function newInstruction() {
  hushed = false;
  if (performance.now() - stoppedAt > 900) hud.beginTask(); // not the tail of the sentence before STOP
}

let sessionNo = 0;
async function startSession(engine?: LocalInfo | null) {
  const offline = engine === undefined ? await pickEngine() : engine;
  const mainTools = await hud.toolManifest();
  const dispatcher = new Dispatcher(mainTools, [...uiTools(controls), ...layoutTools(), ...perceptionTools(perception)], {
    autoApprove: () => cfg.autoApprove,
    sendImage: (b64, mime) => client?.sendImage(b64, mime, true),
    onBusy: (b) => (busy = b),
    onActed: () => visionTimer && pushFrame(true), // show Gemini the result straight away
  });

  client?.close();
  local = null;
  drops = 0;
  hud.local.setActive(!!offline);
  if (offline) setFlag('btn-vision', cfg.watchScreen !== false);
  const me = ++sessionNo;
  const callbacks: LiveCallbacks = {
    onState: (s, detail) => {
      if (me !== sessionNo) return; // late news from a connection that was already replaced
      const prev = liveState;
      liveState = s;
      if (s === 'live' && prev !== 'live') {
        drops = 0;
        local ? toast('Offline mode ready', `${local.model.name} · nothing leaves this PC`, 'success', 5) : toast('Link established', `${cfg.model} · ${dispatcher.manifests.length} tools armed`, 'success', 3);
      }
      if (s === 'error') {
        toast(local ? 'Local model error' : 'Gemini Live error', detail ?? '', 'error', 10);
        hud.log('error', local ? 'local' : 'gemini-live', detail ?? 'session error', { model: cfg.model });
        if (!local && /credits are used up|key was rejected|not available to this key/.test(detail ?? '')) cloudRejected = true;
        if (!local && (cloudRejected || /quota/i.test(detail ?? ''))) fallBack('Gemini is not available right now.');
      }
      if (s === 'reconnecting' && (++drops >= 3 || !navigator.onLine)) fallBack('The connection to Gemini was lost.');
      if (s === 'reconnecting' && detail) hud.log('warn', 'gemini-live', `reconnecting: ${detail}`);
    },
    onAudio: (b64) => {
      if (awaitingFirstAudio && userSpokeAt) {
        $('#latency').textContent = `${Math.round(performance.now() - userSpokeAt)}ms`;
        awaitingFirstAudio = false;
      }
      if (!hushed) player.play(b64);
    },
    onInterrupted: () => player.interrupt(),
    onInputText: (t) => {
      newInstruction();
      turn.user += t;
      subtitleNewUserTurn();
      subtitle('user', t);
      lastSpeech = Date.now();
      userSpokeAt = performance.now();
      awaitingFirstAudio = true;
    },
    onOutputText: (t) => {
      if (hushed) return;
      turn.ai += t;
      subtitle('ai', t);
    },
    onTurnComplete: () => {
      hushed = false;
      turnDone();
      subtitleTurnEnd();
      saveTurn();
    },
    onEarlyTool: (name, args, ok, ms) => {
      turn.tools.push(name);
      const id = `early-${Date.now()}`;
      logStart(id, name, args);
      logEnd(id, ok, ms);
    },
    onToolCall: async (calls) => {
      turn.tools.push(...calls.map((c) => c.name ?? ''));
      const responses = await dispatcher.handle(calls);
      client?.sendToolResponses(responses);
    },
    onToolCancel: (ids) => dispatcher.cancel(ids),
  };
  if (offline) {
    client = local = new LocalClient({ info: offline, config: () => cfg, wake, onThinking: (b) => (thinking = b), onSleep: () => setMic(false), onControl, deaf: () => perception.learningVoice, speakerNote }, callbacks);
    toast('Offline mode', `Loading ${offline.model!.name} on this PC`, 'info', 6);
  } else {
    client = new LiveClient(
      {
        apiKey: cfg.apiKey,
        model: cfg.model,
        voice: cfg.voice,
        systemInstruction: async () => systemPrompt(cfg, await hud.bootContext().catch(() => undefined)),
        declarations: toDeclarations(dispatcher.manifests),
      },
      callbacks,
    );
  }
  applyBranding();
  // Fetch both languages now, so the first sentence already sounds natural.
  if (offline) for (const lang of ['en', 'ur'] as const) hud.voice.prepare(lang, persona(cfg).gender).catch(() => {});
  await client.connect();
  // After the model: loading everything at once makes the first commands slow.
  if (offline) hud.voice.ears().catch(() => {});
}

/** The current exchange, saved to conversation memory when the model finishes its turn. */
const turn = { user: '', ai: '', tools: [] as string[] };
function saveTurn() {
  if (!turn.user.trim() && !turn.ai.trim() && !turn.tools.length) return;
  // Skip turns that only answer internal system events.
  if (!turn.user.startsWith('[SYSTEM EVENT]')) hud.addTurn({ at: Date.now(), user: turn.user.trim(), ai: turn.ai.trim(), tools: [...new Set(turn.tools)] });
  turn.user = turn.ai = '';
  turn.tools = [];
}

function sendTyped(text: string) {
  if (!wantsHindi(text)) text = toUrduScript(text);
  if (!text.trim()) return;
  if (!client?.isLive) return toast('Not connected', local ? 'The local model is not ready.' : 'Waiting for the Gemini Live link…', 'warning');
  turn.user += text;
  subtitleNewUserTurn();
  subtitle('user', text, false);
  userSpokeAt = performance.now();
  awaitingFirstAudio = true;
  newInstruction();
  client.sendText(text);
}

/** The name on the bar follows the persona. */
function applyBranding() {
  $('#model').textContent = local ? `${local.model.name} (offline)` : cfg.model;
  $('.brand').textContent = persona(cfg).name;
  document.title = persona(cfg).name;
}

// ---------------- Settings ----------------
/** Open the settings form; on save, apply the new key/model/voice and reconnect immediately. */
async function settings(firstRun = false, page?: SettingsPage) {
  const saved = await openSettings(cfg, firstRun, page);
  if (!saved) return;
  const changed = (Object.keys(saved) as (keyof AppConfig)[]).filter((k) => saved[k] !== cfg[k]);
  const reconnect = firstRun || (saved as any)._reconnect || needsReconnect(changed);
  cfg = saved;
  cloudRejected = false;
  applyBranding();
  if (!firstRun) toast('Settings saved', reconnect ? 'Reconnecting…' : 'Applied.', 'success', 3);
  if (firstRun) return;
  if (reconnect) await startSession();
  else {
    local?.refresh();
    wakeSettingChanged(changed);
  }
}

/** A new engine, model or key needs a new session. Gemini also reads its name, voice and style only when connecting. */
function needsReconnect(keys: (keyof AppConfig)[]) {
  const always: (keyof AppConfig)[] = ['apiKey', 'engine', 'localModel'];
  const gemini: (keyof AppConfig)[] = ['model', 'voice', 'userTitle', 'persona', 'assistantName', 'gender', 'personality', 'replyLength'];
  return keys.some((k) => always.includes(k) || (!local && gemini.includes(k)));
}

function wakeSettingChanged(keys: (keyof AppConfig)[]) {
  if (!keys.some((k) => k === 'wakeWord' || k === 'persona' || k === 'assistantName')) return;
  if (wakeEnabled()) sleepListen(); // also teaches the wake listener a new name
  else if (!live) mic.stop();
}

let applying = 0;
/** JARVIS changed its own settings: use them, after it has finished its sentence. */
async function settingsChanged(keys: (keyof AppConfig)[]) {
  const saved = await hud.getConfig();
  cfg = saved;
  if (local && keys.some((k) => k === 'gender' || k === 'persona')) local.speaker.gender = persona(cfg).gender as 'male' | 'female';
  applyBranding();
  wakeSettingChanged(keys);
  if (!keys.length) return;
  const me = ++applying;
  const t0 = Date.now();
  while (Date.now() - t0 < 30000 && (Date.now() - t0 < 600 || busy || thinking || speaking() || turn.ai || turn.user)) await new Promise((r) => setTimeout(r, 150));
  if (needsReconnect(keys)) pendingReconnect = true;
  if (me !== applying) return; // a later change will apply everything
  if (pendingReconnect) {
    pendingReconnect = false;
    cloudRejected = false;
    await startSession();
  } else await local?.refresh();
}
let pendingReconnect = false;
let voicePct = 0;

/** "(Sara is speaking.)" for the model, waiting briefly for the check that is still running. */
/** Something went wrong on the screen (an error popup, a frozen app): point it out. */
function screenAlert(text: string) {
  toast('On your screen', text, 'warning', 8);
  if (local) return local.announce(text);
  client?.sendText(`[SYSTEM EVENT] Seen on the user's screen: ${text} Tell the user in one short sentence, in the language you are speaking with them.`);
}

/** A notification arrived: show it, and say the important ones without disturbing an answer. */
function notified(n: { app: string; title: string; body: string; important: boolean; speak: boolean }) {
  const body = n.body.length > 140 ? n.body.slice(0, 140) + '…' : n.body;
  toast(n.app, body ? `${n.title}: ${body}` : n.title, n.important ? 'warning' : 'info', n.important ? 10 : 5);
  if (!n.speak) return;
  const chat = /whatsapp|telegram|messenger|teams|slack|skype|signal|discord|viber|imo/i.test(n.app);
  const line = /call/i.test(`${n.title} ${n.body}`) && chat ? `${n.title} is calling you on ${n.app}.` : chat ? `${n.app} message from ${n.title}. ${body}` : `${n.app}: ${n.title}. ${body}`;
  if (local) return local.announce(line);
  client?.sendText(`[SYSTEM EVENT] New notification. ${line} Tell the user in one short sentence, in the language you are speaking with them.`);
}

/** Who is speaking, who is in view, and what is already known about them: nobody has to be introduced twice. */
async function speakerNote() {
  await Promise.race([perception.checking, new Promise((r) => setTimeout(r, 500))]);
  const s = perception.speaker;
  const speaking = s?.name && Date.now() - s.at < 8000 ? s.name : '';
  const seen = perception.faces.map((f) => f.name).filter((n): n is string => !!n && n !== speaking);
  if (!speaking && !seen.length) return '';
  const facts = await aboutPeople([speaking, ...seen].filter(Boolean).slice(0, 3));
  return `\n(${speaking ? `${speaking} is speaking.` : ''}${seen.length ? ` In view: ${seen.join(', ')}.` : ''}${facts ? ` You already know: ${facts}` : ''})`;
}

/** Memory facts that name these people, so they are not asked again. */
async function aboutPeople(names: string[]) {
  const out: string[] = [];
  for (const n of names) {
    const hits = await hud.memory.relevant(n).catch(() => []);
    out.push(...hits.filter((h) => h.from !== 'conversation' && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '')}\\b`, 'i').test(h.text)).slice(0, 2).map((h) => h.text.slice(0, 160)));
  }
  return out.join(' ');
}

/** A known face is the only one in view and its voice is not known yet: learn the voice quietly. */
const voiceLearnt = new Map<string, number>();
function learnVoiceFromFace(m: { name?: string | null }) {
  if (m.name) return;
  const faces = perception.faces;
  const who = faces.length === 1 ? faces[0].name : null;
  if (!who || Date.now() - (voiceLearnt.get(who) ?? 0) < 120_000) return;
  voiceLearnt.set(who, Date.now());
  perception
    .enrollVoice(who)
    .then(() => hud.log('info', 'people', `Learnt more of ${who}'s voice from the camera`))
    .catch(() => {});
}

async function learnVoice(name?: string) {
  if (!name) {
    const known = (await hud.memory.relevant('what is my name').catch(() => [])).map((m) => m.text.match(/user's name is ([^.]+)/i)?.[1]).find(Boolean);
    if (!known) return local?.tell('Tell me your name first. Say: my name is, and then your name. Then say: remember my voice.');
    name = known;
  }
  const done = perception.learnVoice(name);
  if (!live) await setMic(true);
  local?.tell(`All right, ${name}. Please talk to me for about ten seconds. Tell me about your day.`);
  toast('Learning your voice', 'Talk normally for about ten seconds.', 'info', 10);
  const result = await done;
  if (result) local?.tell(result);
}

function onControl(c: 'settings' | 'memory' | 'learn' | 'voice' | 'watch' | 'unwatch', name?: string) {
  if (c === 'voice') return void learnVoice(name);
  if (c === 'watch' || c === 'unwatch') {
    setWatch(c === 'watch');
    return void local?.tell(c === 'watch' ? "I'm watching your screen. I'll tell you if something goes wrong." : "All right, I've stopped watching your screen.");
  }
  if (c !== 'learn') return void settings(false, c === 'memory' ? 'Memory' : undefined);
  hud.memory.learnFile().then(
    (r) => r && toast('Learned', `${r.learned} · ask me about it`, 'success', 6),
    (e) => toast('Could not learn that', errorText(e), 'error', 8),
  );
}
const errorText = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function modelDownload(e: Extract<AppEvent, { type: 'model-download' }>) {
  if (e.error) return toast('Download failed', `${e.name}: ${e.error}`, 'error', 12);
  if (!e.done) return toast('Downloading model', `${e.name} · ${e.pct}%`, 'info', 5);
  toast('Model ready', `${e.name} is downloaded. Say "use ${e.name.split(':')[0]}" to switch to it.`, 'success', 12);
}

// ---------------- Wiring ----------------
function wireUi() {
  $('#btn-mic').onclick = () => setMic(!live);
  $('#orb').onclick = () => (document.body.classList.contains('mini') ? controls.setMini(false) : setMic(!live));
  $('#btn-more').onclick = () => document.body.classList.toggle('more');
  $('#more').addEventListener('click', (e) => (e.target as HTMLElement).closest('button') && document.body.classList.remove('more'));
  $('#btn-vision').onclick = () => (local ? setWatch(cfg.watchScreen === false) : setVision(!visionTimer));
  $('#btn-camera').onclick = () =>
    perception.cameraOn ? perception.stopCamera() : perception.startCamera(true).catch((e) => toast('Camera unavailable', String(e?.message ?? e), 'error'));
  $('#btn-type').onclick = () => {
    document.body.classList.toggle('typing');
    if (document.body.classList.contains('typing')) $<HTMLInputElement>('#cmd').focus();
  };
  $('#btn-clear').onclick = () => closeAllPanels();
  $('#btn-log').onclick = () => document.body.classList.toggle('log-hidden');
  $('#btn-mini').onclick = () => controls.setMini(true);
  $('#btn-hide').onclick = () => hud.hide();
  $('#btn-power').onclick = () => hud.quit();
  $('#btn-settings').onclick = () => settings();
  // The whole command bar is a click target for its input.
  $('#cmdbar').addEventListener('mousedown', (e) => {
    if (e.target !== $('#cmd')) {
      e.preventDefault();
      $<HTMLInputElement>('#cmd').focus();
    }
  });
  $<HTMLInputElement>('#cmd').onkeydown = (e) => {
    const el = e.target as HTMLInputElement;
    if (e.key === 'Enter') {
      sendTyped(el.value);
      el.value = '';
    } else if (e.key === 'Escape') {
      document.body.classList.remove('typing');
      el.blur();
    }
  };

  hud.onHotkey((a) => {
    if (a === 'toggle-mic') setMic(!live);
    if (a === 'toggle-vision') local ? setWatch(cfg.watchScreen === false) : setVision(!visionTimer);
    if (a === 'toggle-hud') controls.setMini(false);
  });
  const stopBtn = h('button', { id: 'stop-task', 'data-hit': true, title: 'Or press Esc twice' }, 'Stop');
  stopBtn.onclick = () => hud.stopTask();
  $('#orb').after(stopBtn);
  setInterval(() => stopBtn.classList.toggle('show', busy || (!!local && thinking)), 150);

  hud.onFx((e) => {
    if (e.type === 'draw') draw(e);
    if (e.type === 'review') review(e.label, e.seconds);
    if (e.type === 'ask') confirmAction(e.title, e.detail).then((ok) => hud.answer(e.id, ok));
    if (e.type === 'control') {
      const working = busy || thinking || speaking();
      stoppedAt = performance.now();
      clearDrawings();
      denyOpenConfirm();
      if (e.kind === 'stop' || local) local?.interrupt();
      if (e.kind === 'stop') {
        player.interrupt();
        hushed = !local && working;
      }
      if (working) toast(e.kind === 'stop' ? 'Stopped' : 'You have control', e.kind === 'stop' ? 'Tell me what to do next.' : 'I let go of the mouse. Tell me when to continue.', 'warning', 4);
    }
    if (e.type === 'click' || e.type === 'move') rippleAt(e.x, e.y, e.type);
    if (e.type === 'aim') agentPointer(e.x, e.y, e.label ? `Clicking ${e.label}` : '', 'aim');
    if (e.type === 'click') agentPointer(e.x, e.y, e.label ? `Clicked ${e.label}` : 'Click', 'click');
    if (e.type === 'move') agentPointer(e.x, e.y);
    if (e.type === 'scan') scanFx(e.boxes);
    if (e.type === 'target') {
      markRegion(e.box, e.label, 3);
      agentPointer(e.box.x + e.box.width / 2, e.box.y + e.box.height / 2, e.label, 'aim');
    }
    if (e.type === 'type') {
      typingFx(e.text);
      agentPointer(null, null, 'Typing', 'type');
    }
  });
  hud.onEvent((e) => {
    if (e.type === 'settings') return void settingsChanged(e.keys);
    if (e.type === 'memory') return void local?.refresh();
    if (e.type === 'voice-download') {
      if (e.pct % 25 === 0 && e.pct !== voicePct) toast('Natural voice', e.pct < 100 ? `Downloading ${e.pct}%` : 'Downloaded', 'info', 3);
      voicePct = e.pct;
      return;
    }
    if (e.type === 'model-download') return modelDownload(e);
    if (e.type === 'notice') {
      toast(e.title, e.text, 'warning', 20);
      return;
    }
    if (e.type === 'notification') return void notified(e);
    if (e.type === 'screen') return void screenAlert(e.text);
    if (e.type === 'device') {
      toast('Hardware', e.text, 'info', 6);
      client?.sendText(`[SYSTEM EVENT] ${e.text}. Mention it in one short sentence only if useful to the user.`);
      return;
    }
    if (e.type === 'wake-model') {
      $('#status').title = e.pct < 100 ? `Downloading wake-word model ${e.pct}%` : '';
      if (e.pct === 100) toast('Wake word ready', `Say "${persona(cfg).name}" any time.`, 'success', 4);
      return;
    }
    if (e.type === 'voice-model') {
      $('#speaker').textContent = e.pct >= 100 ? '—' : `loading ${e.pct}%`;
      return;
    }
    if (e.type === 'timer') {
      toast(e.label, 'Timer complete', 'warning', 15);
      client?.sendText(`[SYSTEM EVENT] The timer "${e.label}" just finished. Tell the user now, briefly.`);
    }
  });

  // Status bar + clock + idle mic sleep, at 4 Hz (cheap).
  setInterval(() => {
    $('#status').textContent = statusText();
    $('#status').dataset.state = orbState();
    if (local && live && speaking()) lastSpeech = Date.now();
    if (live && mic.level > 0.02) lastSpeech = Date.now();
    if (live && Date.now() - lastSpeech > IDLE_MIC_TIMEOUT) {
      setMic(false);
      toast('Going to sleep', wakeEnabled() ? `Say "${persona(cfg).name}" to wake me.` : `${keys.mic || 'Click the core'} to wake.`, 'info');
    }
  }, 250);
}

/** Exercises the HUD tools with sample data (used by `npm run selftest`). */
async function hudDemo() {
  const tools = new Map(uiTools(controls).map((t) => [t.name, t]));
  const run = (name: string, args: unknown) => tools.get(name)!.run(args);
  document.querySelector('.setup')?.remove();
  await run('show_chart', {
    title: 'Response latency', type: 'area', unit: 'ms',
    labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    series: [{ name: 'p50', values: [420, 380, 350, 410, 300, 280, 260] }, { name: 'p95', values: [900, 820, 760, 880, 640, 600, 560] }],
  });
  await run('show_stats', {
    title: 'Mission status', accent: 'red',
    stats: [
      { label: 'Tasks', value: '12', percent: 75, trend: 'up' },
      { label: 'Uptime', value: '99.9%', percent: 99 },
      { label: 'Errors', value: '0', trend: 'down' },
      { label: 'Tools', value: '43' },
    ],
  });
  await run('show_panel', { title: 'Briefing', content: '## Summary\n- **Voice** link is *ready*\n- Tools armed: `43`\n\n```js\nconsole.log("hello")\n```' });
  await run('show_chart', { title: 'Disk usage', type: 'donut', labels: ['System', 'Apps', 'Media', 'Free'], series: [{ name: 'GB', values: [40, 85, 120, 55] }], unit: 'GB' });
  await run('show_system_monitor', {});
  await run('mark_screen', { x: 400, y: 300, width: 200, height: 120, label: 'TARGET', seconds: 30 });
  await run('point_at', { x: 700, y: 550, label: 'Here', seconds: 30 });
  rippleAt(500, 500);
  toast('Demo', 'All HUD systems nominal', 'success', 30);
  subtitle('user', 'Show me the system status', false);
  subtitle('ai', 'All systems are nominal, sir. Telemetry is on your display.', false);
}
(window as any).__hudDemo = hudDemo;

/** Self-test hook: feed 16 kHz PCM (base64) to a fresh wake-word recognizer; did the name trigger it? */
(window as any).__wakeTest = async (b64: string, name: string) => {
  try {
    let heard = '';
    const w = new WakeWord((h) => (heard = h));
    await Promise.race([w.init([name]), new Promise((_, rej) => setTimeout(() => rej(new Error('wake model load timed out')), 45000))]);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
    for (let i = 0; i < pcm.length; i += 512) w.feed(pcm.slice(i, i + 512));
    w.feed(new Int16Array(16000)); // a second of silence to flush the final result
    for (let i = 0; i < 40 && !heard; i++) await new Promise((r) => setTimeout(r, 100));
    return { woke: !!heard, heard };
  } catch (e: any) {
    return { woke: false, error: String(e?.message ?? e) };
  }
};

/** Self-test hooks: what the assistant is, ask it something in text, or let it hear a recording. */
let turnDone = () => {};
(window as any).__cfg = () => ({ ...cfg, apiKey: undefined });
(window as any).__assistant = () => ({ ready: liveState === 'live', offline: !!local, model: local?.model.name, speaking: speaking(), voice: local?.speaker.lastVoice });
const testTurn = (start: () => void) =>
  new Promise((resolve) => {
    micMuted = true;
    const t0 = performance.now();
    let first = 0;
    const watch = setInterval(() => (first ||= speaking() ? Math.round(performance.now() - t0) : 0), 30);
    const finish = () => {
      clearInterval(watch);
      clearTimeout(t);
      turnDone = () => {};
      resolve({ ms: Math.round(performance.now() - t0), first_ms: first, heard: turn.user, vosk: local?.lastRough, text: turn.ai, tools: [...turn.tools] });
    };
    const t = setTimeout(finish, (window as any).__turnLimit ?? 90000);
    turnDone = finish;
    start();
  });
(window as any).__noise = async (b64: string) => {
  const pcm = new Int16Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
  for (let i = 0; i < pcm.length + 512 * 60; i += 512) {
    const c = i < pcm.length ? pcm.slice(i, i + 512) : new Int16Array(512);
    client?.sendAudio('', c, loudness(c));
    await new Promise((r) => setTimeout(r, 20));
  }
};
(window as any).__bg = () => !!(local as any)?.bgRun;
(window as any).__quick = (text: string) => quickCommand(text).then((q) => q && { call: q.call, control: q.control });
(window as any).__plan = (text: string) => planFor(text);
(window as any).__routines = routines;
(window as any).__askBox = (name: string, args: any) => confirmAction(...question(name, args));
(window as any).__ask = (text: string) => testTurn(() => sendTyped(text));
(window as any).__hear = (b64: string) =>
  testTurn(async () => {
    local?.speaker.stop();
    await new Promise((r) => setTimeout(r, 500));
    const pcm = new Int16Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
    const silence = new Int16Array(512);
    for (let i = 0; i < pcm.length + 512 * 60; i += 512) {
      const c = i < pcm.length ? pcm.slice(i, i + 512) : silence;
      client?.sendAudio('', c, loudness(c));
      await new Promise((r) => setTimeout(r, 28));
    }
  });

/** Self-test hook: load the face models and run detection on a blank image (expects 0 faces). */
(window as any).__faceTest = async () => {
  try {
    const { detectFaces, loadFaceModels } = await import('./live/faces');
    await loadFaceModels();
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    const faces = await detectFaces(c);
    const fa: any = await import('@vladmandic/face-api');
    return { faces: faces.length, backend: fa.tf.getBackend() };
  } catch (e: any) {
    return { error: String(e?.message ?? e) };
  }
};


/** No key is fine when a local model exists. Otherwise ask for a key, but keep looking for a local model. */
async function firstConnection() {
  if (cfg.apiKey || (cfg.engine !== 'cloud' && (await hud.local.detect(true)).available)) return;
  let timer = 0;
  const appeared = new Promise<void>((resolve) => {
    timer = window.setInterval(async () => {
      if (cfg.engine === 'cloud' || !(await hud.local.detect(false)).available) return;
      document.querySelector('.settings')?.remove();
      resolve();
    }, 8000);
  });
  await Promise.race([settings(true), appeared]);
  clearInterval(timer);
}

async function boot() {
  hydrateIcons();
  restoreHudLayout();
  initHitTest();
  initPanels();
  const orb = new Orb($('#orb') as HTMLCanvasElement, () => ({
    mic: mic.level,
    voice: local?.speaker.speaking ? local.speaker.level() : player.speaking ? player.level() : 0,
    spectrum: player.speaking ? player.spectrum() : null,
  }));
  setInterval(() => (orb.state = orbState()), 100);
  wireUi();

  [cfg, keys] = await Promise.all([hud.getConfig(), hud.hotkeys()]);
  applyBranding();
  const hint = (k: string) => (k ? ` (${k})` : '');
  $('#orb').title = `Click${keys.mic ? ` or ${keys.mic}` : ''} to talk`;
  $('#btn-mic').title = `Microphone${hint(keys.mic)}`;
  $('#btn-vision').title = `Stream screen${hint(keys.vision)}`;
  $('#btn-hide').title = `Hide${hint(keys.hud)}`;
  await firstConnection();
  await startSession();
  setInterval(comeBack, 45_000);
  addEventListener('online', () => setTimeout(comeBack, 2000));
  sleepListen(); // listen locally for the name until the user wakes JARVIS
}

window.addEventListener('error', (e) => hud.log('error', 'renderer', e.message, `${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => hud.log('error', 'renderer', String(e.reason?.message ?? e.reason), e.reason?.stack));

boot().catch((e) => {
  hud.log('error', 'boot', String(e?.message ?? e), e?.stack);
  toast('Boot failure', String(e?.message ?? e), 'error', 30);
});
