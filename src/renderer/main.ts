import type { AppConfig } from '../shared/types';
import { $, h, hud } from './bridge';
import { initHitTest } from './hud/hit';
import { hydrateIcons } from './hud/icons';
import { openSettings } from './hud/settings';
import { Orb, type OrbState } from './hud/orb';
import { markRegion, rippleAt, scanFx, subtitle, subtitleNewUserTurn, subtitleTurnEnd, toast, typingFx } from './hud/overlays';
import { closeAllPanels, initPanels } from './hud/panels';
import { accentColor } from './hud/theme';
import { bufToB64, Mic, Player } from './live/audio';
import { WakeWord } from './live/wake';
import { Perception } from './live/perception';
import { perceptionTools } from './tools/perception-tools';
import { layoutTools, restoreHudLayout } from './tools/layout-tools';
import { persona, systemPrompt } from './live/prompt';
import { LiveClient, type LiveState } from './live/session';
import { Dispatcher } from './tools/dispatcher';
import { toDeclarations } from './tools/gemini-schema';
import { uiTools, type HudControls } from './tools/ui-tools';

const IDLE_MIC_TIMEOUT = 5 * 60_000; // auto-sleep the mic after 5 min of silence (saves tokens)

let cfg: AppConfig;
let keys = { mic: '', hud: '', vision: '' };
let client: LiveClient | null = null;
let liveState: LiveState = 'closed';
let busy = false;
let visionTimer = 0;
let lastSpeech = Date.now();
let userSpokeAt = 0;
let awaitingFirstAudio = false;

const player = new Player();
const perception = new Perception({
  sendFrame: (b64) => client?.sendImage(b64),
  onRecognized: (name) => {
    toast('Identity confirmed', name, 'success', 4);
    client?.sendText(`[SYSTEM EVENT] The camera just recognized ${name}. Greet them briefly by name if it fits the moment; otherwise stay silent.`);
  },
  onSpeaker: (m) => {
    $('#speaker').textContent = m.name ? m.name.toUpperCase() : 'UNKNOWN';
    $('#speaker').title = m.candidates.map((c) => `${c.name} ${c.score}`).join(', ');
  },
  onCameraChange: (on) => setFlag('btn-camera', on),
});
/** live = audio streams to Gemini. When not live but wake-on-name is on, audio stays local (Vosk). */
let live = false;
const wake = new WakeWord((heard, recent) => {
  toast(`${persona(cfg).name} online`, `Heard "${heard}"`, 'success', 2);
  setMic(true).then(() => recent.forEach((c) => client?.sendAudio(bufToB64(c.buffer as ArrayBuffer))));
});
const mic = new Mic((b64, pcm, rms) => {
  if (live) {
    client?.sendAudio(b64);
    perception.speech.push(pcm, rms, player.speaking);
  } else wake.feed(pcm);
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
    quietSince = player.speaking ? 0 : quietSince || now;
    if ((now - t0 > 1500 && quietSince && now - quietSince > 700) || now - t0 > 8000) {
      clearInterval(tick);
      restart ? hud.restart() : hud.quit();
    }
  }, 100);
}

function orbState(): OrbState {
  if (liveState === 'error') return 'error';
  if (liveState !== 'live') return 'offline';
  if (busy) return 'thinking';
  if (player.speaking) return 'speaking';
  if (live) return 'listening';
  return 'idle';
}

function statusText(): string {
  switch (liveState) {
    case 'live':
      return busy ? 'EXECUTING' : player.speaking ? 'SPEAKING' : live ? 'LISTENING' : mic.active ? `ASLEEP · SAY "${persona(cfg).name}"` : 'STANDBY';
    case 'connecting': return 'CONNECTING';
    case 'reconnecting': return 'RE-LINKING';
    case 'error': return 'FAULT';
    default: return 'OFFLINE';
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

async function setVision(on: boolean) {
  clearInterval(visionTimer);
  visionTimer = 0;
  if (on) {
    const push = async () => {
      if (!client?.isLive) return;
      try {
        const f = await hud.screenFrame();
        client.sendImage(f.data, f.mimeType);
      } catch {}
    };
    push();
    visionTimer = window.setInterval(push, 1000);
    toast('Vision online', 'Streaming your screen to JARVIS at 1 fps', 'info', 3);
  }
  setFlag('btn-vision', on);
}

// ---------------- Session ----------------
async function startSession() {
  const mainTools = await hud.toolManifest();
  const dispatcher = new Dispatcher(mainTools, [...uiTools(controls), ...layoutTools(), ...perceptionTools(perception)], {
    autoApprove: () => cfg.autoApprove,
    sendImage: (b64, mime) => client?.sendImage(b64, mime),
    onBusy: (b) => (busy = b),
  });

  client?.close();
  client = new LiveClient(
    {
      apiKey: cfg.apiKey,
      model: cfg.model,
      voice: cfg.voice,
      systemInstruction: async () => systemPrompt(cfg, await hud.bootContext().catch(() => undefined)),
      declarations: toDeclarations(dispatcher.manifests),
    },
    {
      onState: (s, detail) => {
        const prev = liveState;
        liveState = s;
        if (s === 'live' && prev !== 'live') toast('Link established', `${cfg.model} · ${dispatcher.manifests.length} tools armed`, 'success', 3);
        if (s === 'error') {
          toast('Gemini Live error', detail ?? '', 'error', 10);
          hud.log('error', 'gemini-live', detail ?? 'session error', { model: cfg.model });
        }
        if (s === 'reconnecting' && detail) hud.log('warn', 'gemini-live', `reconnecting: ${detail}`);
      },
      onAudio: (b64) => {
        if (awaitingFirstAudio && userSpokeAt) {
          $('#latency').textContent = `${Math.round(performance.now() - userSpokeAt)}ms`;
          awaitingFirstAudio = false;
        }
        player.play(b64);
      },
      onInterrupted: () => player.interrupt(),
      onInputText: (t) => {
        turn.user += t;
        subtitleNewUserTurn();
        subtitle('user', t);
        lastSpeech = Date.now();
        userSpokeAt = performance.now();
        awaitingFirstAudio = true;
      },
      onOutputText: (t) => {
        turn.ai += t;
        subtitle('ai', t);
      },
      onTurnComplete: () => {
        subtitleTurnEnd();
        saveTurn();
      },
      onToolCall: async (calls) => {
        turn.tools.push(...calls.map((c) => c.name ?? ''));
        const responses = await dispatcher.handle(calls);
        client?.sendToolResponses(responses);
      },
      onToolCancel: (ids) => dispatcher.cancel(ids),
    },
  );
  await client.connect();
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
  if (!text.trim()) return;
  if (!client?.isLive) return toast('Not connected', 'Waiting for the Gemini Live link…', 'warning');
  turn.user += text;
  subtitleNewUserTurn();
  subtitle('user', text, false);
  userSpokeAt = performance.now();
  awaitingFirstAudio = true;
  client.sendText(text);
}

/** Top-bar name follows the persona: J.A.R.V.I.S, F.R.I.D.A.Y or the custom name. */
function applyBranding() {
  $('#model').textContent = cfg.model.toUpperCase();
  const name = persona(cfg).name.toUpperCase();
  const brand = name.length <= 9 && /^[A-Z]+$/.test(name) ? name.split('').join('.') : name;
  const el = document.querySelector('#topbar .brand')!;
  el.lastChild!.textContent = brand;
  document.title = persona(cfg).name;
}

// ---------------- Settings ----------------
/** Open the settings form; on save, apply the new key/model/voice and reconnect immediately. */
async function settings(firstRun = false) {
  const saved = await openSettings(cfg, firstRun);
  if (!saved) return;
  const keys: (keyof AppConfig)[] = ['apiKey', 'model', 'voice', 'userTitle', 'persona', 'assistantName', 'gender', 'personality'];
  const reconnect = firstRun || (saved as any)._reconnect || keys.some((k) => saved[k] !== cfg[k]);
  cfg = saved;
  applyBranding();
  if (!firstRun) toast('Settings saved', reconnect ? `Reconnecting with ${cfg.model}…` : 'Applied.', 'success', 3);
  if (reconnect && !firstRun) await startSession();
}

// ---------------- Wiring ----------------
function wireUi() {
  $('#btn-mic').onclick = () => setMic(!live);
  $('#orb').onclick = () => (document.body.classList.contains('mini') ? controls.setMini(false) : setMic(!live));
  $('#btn-expand').onclick = () => controls.setMini(false);
  $('#btn-vision').onclick = () => setVision(!visionTimer);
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
    if (a === 'toggle-vision') setVision(!visionTimer);
    if (a === 'toggle-hud') controls.setMini(false);
  });
  hud.onFx((e) => {
    if (e.type === 'click' || e.type === 'move') rippleAt(e.x, e.y, e.type);
    if (e.type === 'scan') scanFx(e.boxes);
    if (e.type === 'target') markRegion(e.box, e.label, 3);
    if (e.type === 'type') typingFx(e.text);
  });
  hud.onEvent((e) => {
    if (e.type === 'notice') {
      toast(e.title, e.text, 'warning', 20);
      return;
    }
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
      $('#speaker').textContent = e.pct >= 100 ? '—' : `MODEL ${e.pct}%`;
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
    $('#clock').textContent = new Date().toLocaleTimeString([], { hour12: false });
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


async function boot() {
  hydrateIcons();
  restoreHudLayout();
  initHitTest();
  initPanels();
  const orb = new Orb($('#orb') as HTMLCanvasElement, () => ({
    mic: mic.level,
    voice: player.speaking ? player.level() : 0,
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
  if (!cfg.apiKey) await settings(true);
  await startSession();
  sleepListen(); // listen locally for the name until the user wakes JARVIS
}

window.addEventListener('error', (e) => hud.log('error', 'renderer', e.message, `${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => hud.log('error', 'renderer', String(e.reason?.message ?? e.reason), e.reason?.stack));

boot().catch((e) => {
  hud.log('error', 'boot', String(e?.message ?? e), e?.stack);
  toast('Boot failure', String(e?.message ?? e), 'error', 30);
});
