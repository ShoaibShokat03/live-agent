import { routines } from '../live/plan';
import { toFact } from '../../shared/facts';
import type { AppConfig, LocalInfo, ModelInfo, ModelList } from '../../shared/types';
import { $, h, hud } from '../bridge';
import { iconEl } from './icons';

/** Gemini Live prebuilt voices, grouped by how they sound. */
const MALE_VOICES = ['Charon', 'Orus', 'Fenrir', 'Puck', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Algenib', 'Rasalgethi', 'Alnilam', 'Schedar', 'Achird', 'Zubenelgenubi', 'Sadachbia', 'Sadaltager'];
const FEMALE_VOICES = ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Callirrhoe', 'Autonoe', 'Despina', 'Erinome', 'Laomedeia', 'Achernar', 'Gacrux', 'Pulcherrima', 'Vindemiatrix', 'Sulafat'];
const DEFAULT_VOICE = { male: 'Charon', female: 'Kore' } as const;
const PERSONA_PRESETS = {
  jarvis: { name: 'JARVIS', gender: 'male' as const, voice: 'Charon' },
  friday: { name: 'FRIDAY', gender: 'female' as const, voice: 'Kore' },
};

export type SettingsPage = 'AI & models' | 'Assistant' | 'Voice' | 'Memory' | 'Control & safety' | 'Connections';

const mask = (k: string) => (k ? `${k.slice(0, 4)}…${k.slice(-4)}` : '');
const cleanKey = (s: string) => s.replace(/[\s"'`]/g, '');

function friendly(err: unknown): string {
  const m = String((err as any)?.message ?? err);
  if (/API key not valid|API_KEY_INVALID|PERMISSION_DENIED|401|403/i.test(m)) return 'This key was rejected by Google. Copy it again from AI Studio.';
  if (/credit|prepay|billing|402/i.test(m)) return 'Key is valid, but the account has no credits. Top up in AI Studio → Billing.';
  if (/fetch failed|ENOTFOUND|network/i.test(m)) return 'No connection to Google. Check your internet.';
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').replace(/^Error: /, '').slice(0, 200);
}

// ---------- Form controls ----------
type Options = [value: string, label: string][];

function select(options: Options, value: string): HTMLSelectElement {
  const s = h('select', { class: 'set-select' });
  s.append(...options.map(([v, label]) => h('option', { value: v }, label)));
  s.value = value;
  return s;
}

function fillModels(sel: HTMLSelectElement, models: ModelInfo[], current: string) {
  sel.innerHTML = '';
  if (current && !models.some((m) => m.id === current)) sel.append(h('option', { value: current }, `${current}  (current)`));
  for (const m of models) sel.append(h('option', { value: m.id }, m.name === m.id ? m.id : `${m.name} — ${m.id}`));
  sel.value = current || (models[0]?.id ?? '');
}

/** A row of buttons for a few choices, so all of them are visible at once. */
function choice(options: Options, value: string) {
  const el = h('div', { class: 'seg', role: 'radiogroup' });
  const c = { el, value };
  const all: Options = options.some(([v]) => v === value) ? options : [...options, [value, value]];
  for (const [v, label] of all) {
    const b = h('button', { class: 'seg-btn', role: 'radio', type: 'button' }, label);
    const paint = () => {
      b.classList.toggle('on', c.value === v);
      b.setAttribute('aria-checked', String(c.value === v));
    };
    b.addEventListener('click', () => {
      c.value = v;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    el.addEventListener('change', paint);
    paint();
    el.append(b);
  }
  return c;
}

function toggle(on: boolean): HTMLInputElement {
  const b = h('input', { type: 'checkbox', class: 'switch', role: 'switch' });
  b.checked = on;
  return b;
}

/** One setting: what it is, what it does, and its control. */
function item(label: string, about: string, ...control: Node[]): HTMLElement {
  return h('div', { class: 'set-item' }, h('div', { class: 'set-about' }, h('b', {}, label), h('span', {}, about)), h('div', { class: 'set-control' }, ...control));
}
/** Same, with the control underneath at full width. */
function wide(label: string, about: string, ...control: Node[]): HTMLElement {
  const el = item(label, about, ...control);
  el.classList.add('wide');
  return el;
}
const group = (title: string, ...items: HTMLElement[]) => h('section', { class: 'set-card' }, h('h3', {}, title), ...items);

/**
 * Full-screen settings. Resolves with the saved config, or null if closed without saving.
 * `firstRun` needs a key or a local model and can't be closed. Memory changes are saved at once.
 */
export function openSettings(cfg: AppConfig, firstRun = false, startPage: SettingsPage = 'AI & models'): Promise<AppConfig | null> {
  document.querySelector('.settings')?.remove();
  return new Promise((resolve) => {
    // ---------------- AI & models ----------------
    const engine = choice([['auto', 'Automatic'], ['cloud', 'Gemini only'], ['local', 'Offline only']], cfg.engine);
    const key = h('input', { type: 'password', spellcheck: 'false', autocomplete: 'off', placeholder: cfg.apiKey ? `Saved key ${mask(cfg.apiKey)} — leave empty to keep it` : 'Paste your Gemini API key' });
    const showBtn = h('button', { class: 'btn ghost', title: 'Show / hide key' }, iconEl('eye', 14));
    const pasteBtn = h('button', { class: 'btn ghost', title: 'Paste from clipboard' }, iconEl('copy', 14), ' Paste');
    const testBtn = h('button', { class: 'btn ghost', title: 'Check the key and load its models' }, 'Test');
    const keyStatus = h('div', { class: 'set-status' });
    const liveSel = h('select', { class: 'set-select' });
    const visionSel = h('select', { class: 'set-select' });
    fillModels(liveSel, [], cfg.model);
    fillModels(visionSel, [], cfg.visionModel);

    const localSel = select([['', 'Looking for local models…']], '');
    const localStatus = h('div', { class: 'set-status' });
    let localsLoaded = false;
    const showLocals = (i: LocalInfo) => {
      const ability = (m: (typeof i.models)[number]) => [m.tools && 'controls the PC', m.audio && 'hears', m.vision && 'sees'].filter(Boolean).join(', ') || 'chat only';
      localSel.innerHTML = '';
      localSel.append(h('option', { value: '' }, i.model ? 'Choose the best one for me' : 'None found'), ...i.models.map((m) => h('option', { value: m.name }, `${m.name} — ${ability(m)}`)));
      localSel.value = i.models.some((m) => m.name === cfg.localModel) ? cfg.localModel : '';
      localsLoaded = i.models.length > 0;
      localStatus.className = `set-status ${i.available ? 'ok' : 'bad'}`;
      localStatus.textContent = i.available ? `Connected by itself · using ${i.model!.name} · ${(i.model!.size / 1e9).toFixed(1)} GB` : i.reason;
      refreshFooter();
    };
    const creative = choice([['', 'Normal'], ['0', 'Exact'], ['0.7', 'Creative'], ['1', 'Wild']], String(cfg.creativity ?? ''));
    const context = choice([['4096', 'Normal'], ['8192', 'Larger']], String(cfg.contextSize));
    const think = toggle(cfg.thinking);

    // ---------------- Assistant ----------------
    const personaPick = choice([['jarvis', 'J.A.R.V.I.S'], ['friday', 'F.R.I.D.A.Y'], ['custom', 'My own']], cfg.persona);
    const nameIn = h('input', { type: 'text', value: cfg.assistantName, spellcheck: 'false', maxlength: '24', placeholder: 'Assistant name' });
    const gender = choice([['male', 'Male'], ['female', 'Female']], cfg.gender);
    const personality = h('textarea', { class: 'set-area', rows: '3', spellcheck: 'false', placeholder: 'e.g. Cheerful, sarcastic, speaks like a ship\'s captain' });
    personality.value = cfg.personality;
    const tone = choice([['formal', 'Formal'], ['friendly', 'Friendly'], ['casual', 'Casual']], cfg.tone);
    const humor = choice([['none', 'None'], ['light', 'A little'], ['witty', 'Witty']], cfg.humor);
    const energy = choice([['calm', 'Calm'], ['lively', 'Lively']], cfg.energy);
    const backstory = h('textarea', { class: 'set-area', rows: '3', spellcheck: 'false', maxlength: '400', placeholder: 'e.g. You love cricket and old Urdu poetry, you grew up in Lahore, and you are honest even when it is not what I want to hear.' });
    backstory.value = cfg.backstory ?? '';
    const title = h('input', { type: 'text', value: cfg.userTitle, spellcheck: 'false', maxlength: '30', placeholder: 'sir' });
    const length = choice([['short', 'Short'], ['normal', 'Normal'], ['detailed', 'Detailed']], cfg.replyLength);

    // ---------------- Voice ----------------
    const voiceSel = h('select', { class: 'set-select' });
    const fillVoices = (keep?: string) => {
      const list = gender.value === 'female' ? FEMALE_VOICES : MALE_VOICES;
      voiceSel.innerHTML = '';
      voiceSel.append(...list.map((v) => h('option', { value: v }, v)));
      voiceSel.value = keep && list.includes(keep) ? keep : DEFAULT_VOICE[gender.value as 'male' | 'female'];
    };
    fillVoices(cfg.voice);
    const rate = choice([['0.9', 'Slow'], ['1.08', 'Normal'], ['1.25', 'Fast'], ['1.5', 'Very fast']], String(cfg.speechRate));
    const voiceStatus = h('div', { class: 'set-status' });
    const tryVoice = (lang: 'en' | 'ur', text: string) => {
      const b = h('button', { class: 'btn ghost' }, iconEl('mic', 13), lang === 'en' ? ' Hear English' : ' Hear Urdu');
      b.addEventListener('click', async () => {
        b.disabled = true;
        voiceStatus.className = 'set-status busy';
        voiceStatus.textContent = 'Preparing the voice…';
        try {
          await hud.voice.prepare(lang, gender.value as 'male' | 'female');
          const a = await hud.voice.say(text, lang, gender.value as 'male' | 'female', Number(rate.value));
          if (!a) throw new Error('This voice is not available yet.');
          const ctx = new AudioContext();
          const buf = ctx.createBuffer(1, a.samples.length, a.rate);
          buf.copyToChannel(new Float32Array(a.samples), 0);
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(ctx.destination);
          src.onended = () => ctx.close();
          src.start();
          voiceStatus.className = 'set-status ok';
          voiceStatus.textContent = 'Natural voice ready. It works without internet.';
        } catch (e) {
          voiceStatus.className = 'set-status bad';
          voiceStatus.textContent = friendly(e);
        }
        b.disabled = false;
      });
      return b;
    };

    const customRows = [
      item('Name', 'Also the word that wakes it up.', nameIn),
      item('Voice type', 'Used for every language.', gender.el),
      wide('Personality', 'Describe how it should behave and talk.', personality),
    ];
    const syncPersona = () => {
      const preset = PERSONA_PRESETS[personaPick.value as 'jarvis' | 'friday'];
      if (preset) {
        nameIn.value = preset.name;
        if (gender.value !== preset.gender) {
          gender.value = preset.gender;
          gender.el.dispatchEvent(new Event('change'));
          fillVoices(preset.voice);
        }
      }
      customRows.forEach((r) => r.classList.toggle('hidden', personaPick.value !== 'custom'));
    };
    personaPick.el.addEventListener('change', syncPersona);
    gender.el.addEventListener('change', () => fillVoices(voiceSel.value));

    // ---------------- Memory (saved at once) ----------------
    const memStatus = h('div', { class: 'set-status' });
    const memList = h('div', { class: 'mem-list' });
    const memFind = h('input', { type: 'text', spellcheck: 'false', placeholder: 'Find in memory…' });
    const factIn = h('input', { type: 'text', spellcheck: 'true', maxlength: '500', placeholder: 'e.g. My car is a red Corolla' });
    const kind = choice([['fact', 'Fact'], ['rule', 'Rule']], 'fact');
    const addBtn = h('button', { class: 'btn approve' }, 'ADD');
    const noteIn = h('textarea', { class: 'set-area', rows: '3', placeholder: 'Paste prices, instructions, notes, anything you want to ask about later…' });
    const noteBtn = h('button', { class: 'btn ghost' }, 'Learn this text');
    const docBtn = h('button', { class: 'btn ghost' }, iconEl('copy', 13), ' Learn a file');
    kind.el.classList.add('local-only');
    kind.el.addEventListener('change', () => (factIn.placeholder = kind.value === 'rule' ? 'e.g. Always answer me in Urdu' : 'e.g. My car is a red Corolla'));
    const tell = (text: string, state: 'ok' | 'bad' | 'busy') => {
      memStatus.className = `set-status ${state}`;
      memStatus.textContent = text;
    };
    const filterMemory = () => {
      const q = memFind.value.toLowerCase();
      for (const el of memList.querySelectorAll<HTMLElement>('.mem')) el.classList.toggle('hidden', !el.textContent!.toLowerCase().includes(q));
    };
    memFind.addEventListener('input', filterMemory);
    const refreshMemory = async () => {
      const m = await hud.memory.list();
      const people = (await hud.people.list().catch(() => [])).filter((p) => p.voiceSamples);
      memList.innerHTML = '';
      const line = (tag: string, text: string, at: string, id: string, drop: () => Promise<unknown> = () => hud.memory.forget(id)) => {
        const del = h('button', { class: 'mem-del', title: 'Delete', 'aria-label': `Delete: ${text}` }, '✕');
        del.addEventListener('click', async () => {
          await drop();
          tell('Deleted.', 'ok');
          refreshMemory();
        });
        memList.append(h('div', { class: 'mem' }, h('b', { class: `tag ${tag.toLowerCase()}` }, tag), h('span', {}, text), h('i', {}, new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })), del));
      };
      for (const p of people) line('Voice', `${p.name} — recognised by voice`, p.since, '', () => hud.people.forget(p.name));
      for (const d of m.docs) line('File', `${d.title} — ${d.parts} part${d.parts === 1 ? '' : 's'}`, d.at, d.id);
      for (const i of m.items) line(i.kind === 'rule' ? 'Rule' : 'Fact', i.text, i.at, i.id);
      for (const [key, r] of Object.entries(routines.all())) line('Task', `${r.said} (${r.steps.length} step${r.steps.length === 1 ? '' : 's'}, done without thinking)`, new Date(r.at).toISOString(), key, async () => routines.drop(key));
      if (!memList.children.length) memList.append(h('p', { class: 'empty' }, 'Nothing saved yet. Say "remember that…" at any time, or add something above.'));
      filterMemory();
    };
    const memAction = async (btn: HTMLButtonElement, work: () => Promise<string>) => {
      btn.disabled = true;
      tell('Working…', 'busy');
      try {
        tell(await work(), 'ok');
        await refreshMemory();
      } catch (e) {
        tell(friendly(e), 'bad');
      }
      btn.disabled = false;
    };
    const addFact = () =>
      memAction(addBtn, async () => {
        const t = factIn.value.trim();
        if (!t) return 'Type something to remember first.';
        const r = await hud.memory.add(kind.value === 'rule' ? t : toFact(t), kind.value as 'fact' | 'rule');
        factIn.value = '';
        return r.already ? 'That was already saved.' : r.replaced ? `Updated. It replaced: ${r.replaced}` : 'Saved to memory.';
      });
    addBtn.addEventListener('click', addFact);
    factIn.addEventListener('keydown', (e) => e.key === 'Enter' && addFact());
    docBtn.addEventListener('click', () => memAction(docBtn, async () => {
      const r = await hud.memory.learnFile();
      return r ? `Learned ${r.learned}. Ask about it any time.` : '';
    }));
    noteBtn.addEventListener('click', () => memAction(noteBtn, async () => {
      const t = noteIn.value.trim();
      if (!t) return 'Paste some text first.';
      const r = await hud.memory.learnText(t.split('\n')[0].slice(0, 50), t);
      noteIn.value = '';
      return `Learned: ${r.learned}`;
    }));
    refreshMemory();

    // ---------------- Control & safety ----------------
    const speed = choice([['slow', 'Slow'], ['normal', 'Normal'], ['fast', 'Fast'], ['instant', 'Instant']], cfg.cursorSpeed);
    const pause = toggle(cfg.reviewPause);
    const wakeBox = toggle(cfg.wakeWord !== false);
    const autoBox = toggle(!!cfg.startWithWindows);
    const keepBox = toggle(cfg.keepRunning !== false);
    const watchBox = toggle(cfg.watchScreen !== false);
    const notif = choice([['important', 'Important'], ['all', 'All'], ['off', 'Off']], cfg.notifications ?? 'important');
    const approve = toggle(cfg.autoApprove);

    // ---------------- Connections ----------------
    let reconnectNeeded = false;
    const connList = h('div', { class: 'conn-list' }, 'Loading connectors…');
    const renderConns = (list: { name: string; ok: boolean; tools: number; error?: string }[]) => {
      connList.innerHTML = '';
      if (!list.length) connList.append(h('p', { class: 'empty' }, 'No connectors yet. Click EDIT to add GitHub, Gmail, Slack, smart home…'));
      for (const c of list) connList.append(h('div', { class: `conn ${c.ok ? 'ok' : 'bad'}`, title: c.error ?? '' }, iconEl(c.ok ? 'success' : 'error', 13), ` ${c.name}`, h('b', {}, c.ok ? `${c.tools} tools` : 'failed')));
    };
    hud.mcp.status().then(renderConns).catch(() => renderConns([]));
    const button = (text: string, run: () => void) => {
      const b = h('button', { class: 'btn ghost' }, text);
      b.addEventListener('click', run);
      return b;
    };
    const editConns = button('Edit', () => hud.mcp.open());
    const reloadConns = button('Reload', async () => {
      connList.textContent = 'Reconnecting…';
      renderConns(await hud.mcp.reload());
      reconnectNeeded = true;
      refreshFooter();
    });

    // ---------------- Page ----------------
    const actions = (...b: Node[]) => h('div', { class: 'set-actions' }, ...b);
    const pages: [SettingsPage, Parameters<typeof iconEl>[0], string, HTMLElement[]][] = [
      ['AI & models', 'activity', 'Which brain answers you, online and offline.', [
        group('Brain',
          item('Which AI to use', 'Automatic uses Gemini when online and the local model when not. Offline only: nothing leaves this PC.', engine.el)),
        group('Offline model on this PC',
          item('Local model', 'Found and connected automatically. Nothing to set up.', localSel, localStatus),
          item('Creativity', 'Exact gives steady answers. Creative gives more variety.', creative.el),
          item('Short-term memory', 'How much of the conversation it keeps in mind. Larger needs more memory and is slower.', context.el),
          item('Think before answering', 'Better for hard questions, but much slower on this PC.', think)),
        group('Gemini (online)',
          wide('API key', 'Free at aistudio.google.com/apikey. Stored encrypted on this PC.', h('div', { class: 'setup-row' }, key, showBtn, pasteBtn, testBtn), keyStatus),
          item('Voice model', 'The live model you talk to.', liveSel),
          item('Screen model', 'Finds things on your screen.', visionSel)),
      ]],
      ['Assistant', 'power', 'Who it is and how it talks to you.', [
        group('Identity', item('Assistant', 'JARVIS is calm and British. FRIDAY is warm and quick.', personaPick.el), ...customRows),
        group('Personality',
          item('Tone', 'How it talks to you.', tone.el),
          item('Humour', 'How often it jokes.', humor.el),
          item('Energy', 'Calm and steady, or lively.', energy.el),
          wide('Its own character', 'Its story, likes and opinions. It stays this person in every conversation.', backstory)),
        group('Conversation',
          item('It calls you', 'For example sir, boss, or your name.', title),
          item('Answer length', 'Short is also the fastest.', length.el)),
      ]],
      ['Voice', 'mic', 'How it sounds in English and Urdu.', [
        group('Offline voice',
          item('Speed', 'How fast it speaks.', rate.el),
          wide('Listen', 'Natural voices that run on this PC. Each one is downloaded once (about 60 MB).', actions(tryVoice('en', 'Good evening. All systems are ready, and I am at your service.'), tryVoice('ur', 'السلام علیکم۔ میں حاضر ہوں، بتائیے کیا مدد کروں؟')), voiceStatus)),
        group('Online voice', item('Gemini voice', 'Used while talking through Gemini. Speaks both languages.', voiceSel)),
        group('Wake word', item('Wake on its name', 'While asleep it listens for its name. That audio never leaves this PC.', wakeBox)),
      ]],
      ['Memory', 'copy', 'What it knows about you. Changes here are saved straight away.', [
        group('Teach it something',
          wide('Remember', 'A fact is something to know. A rule is how it should behave from now on.', h('div', { class: 'setup-row' }, factIn, kind.el, addBtn)),
          wide('Knowledge', 'Teach it a document or any text, then ask questions about it. PDF, Word and text files.', noteIn, actions(noteBtn, docBtn)),
          memStatus),
        group('Everything it remembers', memFind, memList),
      ]],
      ['Control & safety', 'eye', 'How it uses your mouse, and when it must ask.', [
        group('Mouse', item('Cursor speed', 'Slow is easier to follow with your eyes.', speed.el)),
        group('Safety',
          item('Pause before risky clicks', 'Waits 3 seconds before a click that sends, posts or deletes.', pause),
          item('Run commands without asking', 'Not recommended. Commands and file changes would run with no question.', approve)),
        group('Screen', item('Watch the screen', 'Keeps track of what opens, switches and pops up, looks when you ask about the screen, and tells you about error popups. Offline, nothing leaves this PC.', watchBox)),
        group('Notifications', item('Read aloud', 'Important: messages, calls and urgent ones. The rest are shown quietly. Ask "any notifications?" any time.', notif.el)),
        group('Start',
          item('Start with Windows', 'Starts when you sign in to Windows.', autoBox),
          item('Keep running', 'Starts again by itself if it closes by accident. Quit from the tray to close it.', keepBox)),
      ]],
      ['Connections', 'maximize', 'Other services it can use, and its logs.', [
        group('Connectors', wide('Services', 'Add tools such as GitHub, Gmail, Slack or your smart home.', connList, actions(editConns, reloadConns))),
        group('Troubleshooting', item('Error logs', 'Opens the folder with the log files.', button('Open logs', () => hud.openLogs()))),
      ]],
    ];

    const save = h('button', { class: 'btn approve', title: 'Ctrl+S' }, 'Save');
    const cancel = h('button', { class: 'btn deny', title: 'Esc' }, 'Close');
    const footNote = h('div', { class: 'set-note' });
    const find = h('input', { type: 'text', class: 'set-find', spellcheck: 'false', placeholder: 'Search settings…' });
    const nav = h('nav', { class: 'set-nav' });
    const views = pages.map(([name, icon, about, cards]) => {
      const view = h('div', { class: 'set-page' }, h('header', {}, h('h2', {}, name), h('p', {}, about)), ...cards);
      const b = h('button', { class: 'set-tab' }, iconEl(icon, 15), h('span', {}, name));
      b.addEventListener('click', () => {
        find.value = '';
        show(name);
      });
      nav.append(b);
      return { name, view, b };
    });
    const body = h('main', { class: 'set-body' }, ...views.map((v) => v.view));
    function show(name: SettingsPage) {
      card.classList.remove('searching');
      for (const el of body.querySelectorAll('.no-match')) el.classList.remove('no-match');
      for (const v of views) {
        v.view.classList.toggle('hidden', v.name !== name);
        v.b.classList.toggle('on', v.name === name);
      }
      body.scrollTop = 0;
    }
    let before: SettingsPage = startPage;
    find.addEventListener('input', () => {
      const q = find.value.trim().toLowerCase();
      if (!q) return show(before);
      if (!card.classList.contains('searching')) before = views.find((v) => v.b.classList.contains('on'))?.name ?? startPage;
      card.classList.add('searching');
      for (const v of views) {
        let any = false;
        for (const c of v.view.querySelectorAll('.set-card')) {
          let hit = false;
          for (const el of c.querySelectorAll<HTMLElement>('.set-item')) {
            const match = !el.classList.contains('hidden') && `${v.name} ${c.querySelector('h3')!.textContent} ${el.textContent}`.toLowerCase().includes(q);
            el.classList.toggle('no-match', !match);
            hit ||= match;
          }
          c.classList.toggle('no-match', !hit);
          any ||= hit;
        }
        v.view.classList.toggle('hidden', !any);
        v.b.classList.toggle('on', any);
      }
      body.scrollTop = 0;
    });

    const card = h(
      'div',
      { class: 'settings', 'data-hit': true, role: 'dialog', 'aria-label': 'Settings' },
      h('aside', { class: 'set-side' }, h('div', { class: 'set-brand' }, firstRun ? 'Welcome' : 'Settings'), find, nav, h('div', { class: 'set-tip' }, 'You can also just ask: "talk slower", "go offline", "call me boss", "use a female voice".')),
      h('div', { class: 'set-main' }, body, h('div', { class: 'set-foot' }, footNote, h('div', { class: 'set-actions' }, firstRun ? null : cancel, save))),
    );
    if (firstRun) body.prepend(h('p', { class: 'set-welcome' }, 'Paste a Gemini API key below to start. Or use it offline without a key: install Ollama and run "ollama pull gemma4:e2b", and it connects by itself.'));

    // ---------------- Saving ----------------
    /** Only what was changed here, so a setting changed by voice meanwhile is kept. */
    const changes = (): Partial<AppConfig> => {
      const typed = cleanKey(key.value);
      const form: Partial<AppConfig> = {
        ...(typed ? { apiKey: typed } : {}),
        engine: engine.value as AppConfig['engine'],
        model: liveSel.value || cfg.model,
        visionModel: visionSel.value || cfg.visionModel,
        ...(localsLoaded ? { localModel: localSel.value } : {}),
        creativity: creative.value === '' ? null : Number(creative.value),
        contextSize: Number(context.value),
        thinking: think.checked,
        persona: personaPick.value as AppConfig['persona'],
        assistantName: nameIn.value.trim() || 'Assistant',
        gender: gender.value as AppConfig['gender'],
        personality: personality.value.trim(),
        userTitle: title.value.trim() || 'sir',
        replyLength: length.value as AppConfig['replyLength'],
        voice: voiceSel.value,
        speechRate: Number(rate.value),
        wakeWord: wakeBox.checked,
        cursorSpeed: speed.value as AppConfig['cursorSpeed'],
        reviewPause: pause.checked,
        startWithWindows: autoBox.checked,
        keepRunning: keepBox.checked,
        watchScreen: watchBox.checked,
        notifications: notif.value as AppConfig['notifications'],
        tone: tone.value as AppConfig['tone'],
        humor: humor.value as AppConfig['humor'],
        energy: energy.value as AppConfig['energy'],
        backstory: backstory.value.trim(),
        autoApprove: approve.checked,
      };
      return Object.fromEntries(Object.entries(form).filter(([k, v]) => v !== cfg[k as keyof AppConfig]));
    };
    let saving = false;
    let warned = false;
    const note = (text: string, bad = false) => {
      footNote.textContent = text;
      footNote.classList.toggle('bad', bad);
    };
    function refreshFooter() {
      if (saving) return;
      warned = false;
      const n = Object.keys(changes()).length + (reconnectNeeded ? 1 : 0);
      card.classList.toggle('dirty', n > 0);
      note(n ? `${n} unsaved change${n === 1 ? '' : 's'}` : 'Everything is saved');
    }
    const close = (result: AppConfig | null) => {
      card.remove();
      resolve(result);
    };
    const tryClose = () => {
      if (firstRun || saving) return;
      if (!card.classList.contains('dirty') || warned) return close(null);
      warned = true;
      note('You have unsaved changes. Close again to throw them away.', true);
    };
    async function go() {
      if (saving) return;
      const patch = changes();
      saving = save.disabled = true;
      save.textContent = 'SAVING…';
      try {
        if (patch.apiKey && patch.apiKey.length < 30) throw new Error('That key looks too short. Copy the whole key from AI Studio.');
        const offlineOk = engine.value !== 'cloud' && (engine.value === 'local' || (await hud.local.detect(true)).available);
        if (!patch.apiKey && !cfg.apiKey && !offlineOk) throw new Error(engine.value === 'cloud' ? 'Gemini only needs an API key. Paste one, or choose Automatic.' : 'Paste your API key first.');
        const saved = await hud.setConfig(patch);
        close(reconnectNeeded ? ({ ...saved, _reconnect: true } as AppConfig) : saved);
      } catch (e) {
        const text = friendly(e);
        if (/\bkey\b/i.test(text)) {
          find.value = '';
          show('AI & models');
          key.classList.add('bad');
          key.scrollIntoView({ block: 'center' });
        }
        note(text, true);
      } finally {
        saving = save.disabled = false;
        save.textContent = 'Save';
      }
    }
    save.addEventListener('click', go);
    cancel.addEventListener('click', tryClose);
    body.addEventListener('input', refreshFooter);
    body.addEventListener('change', refreshFooter);
    card.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        go();
      } else if (e.key === 'Escape') tryClose();
    });

    // ---------------- API key ----------------
    let loadedFor = '';
    let seq = 0;
    const loadModels = async (k: string) => {
      if (!k || k === loadedFor) return;
      const mine = ++seq;
      keyStatus.className = 'set-status busy';
      keyStatus.textContent = 'Checking key and loading models…';
      try {
        const list: ModelList = await hud.listModels(k);
        if (mine !== seq) return;
        loadedFor = k;
        fillModels(liveSel, list.live, liveSel.value || cfg.model);
        fillModels(visionSel, list.vision, visionSel.value || cfg.visionModel);
        keyStatus.className = 'set-status ok';
        keyStatus.textContent = `Key valid · ${list.live.length} voice models · ${list.vision.length} screen models`;
      } catch (e) {
        if (mine !== seq) return;
        keyStatus.className = 'set-status bad';
        keyStatus.textContent = friendly(e);
      }
    };
    let debounce = 0;
    key.addEventListener('input', () => {
      key.classList.remove('bad');
      clearTimeout(debounce);
      const k = cleanKey(key.value);
      if (k.length >= 30) debounce = window.setTimeout(() => loadModels(k), 500);
    });
    key.addEventListener('keydown', (e) => e.key === 'Enter' && go());
    showBtn.addEventListener('click', () => {
      key.type = key.type === 'password' ? 'text' : 'password';
      key.focus();
    });
    pasteBtn.addEventListener('click', async () => {
      key.value = cleanKey(await hud.readClipboard());
      key.dispatchEvent(new Event('input', { bubbles: true }));
      key.focus();
    });
    testBtn.addEventListener('click', () => {
      loadedFor = '';
      const k = cleanKey(key.value) || cfg.apiKey;
      if (k) loadModels(k);
      else {
        keyStatus.className = 'set-status bad';
        keyStatus.textContent = 'Paste a key first.';
      }
    });

    syncPersona();
    show(startPage);
    $('#modal').append(card);
    refreshFooter();
    hud.local.detect(true).then(showLocals);
    if (cfg.apiKey) loadModels(cfg.apiKey);
    else if (cfg.keyIssue) {
      keyStatus.className = 'set-status bad';
      keyStatus.textContent = cfg.keyIssue;
    }
    setTimeout(() => (startPage === 'Memory' ? factIn : firstRun ? key : find).focus({ preventScroll: true }), 100);
  });
}
