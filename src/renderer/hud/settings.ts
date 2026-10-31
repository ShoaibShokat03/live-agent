import type { AppConfig, ModelInfo, ModelList } from '../../shared/types';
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

const mask = (k: string) => (k ? `${k.slice(0, 4)}…${k.slice(-4)}` : '');
const cleanKey = (s: string) => s.replace(/[\s"'`]/g, '');

function friendly(err: unknown): string {
  const m = String((err as any)?.message ?? err);
  if (/API key not valid|API_KEY_INVALID|PERMISSION_DENIED|401|403/i.test(m)) return 'This key was rejected by Google. Copy it again from AI Studio.';
  if (/credit|prepay|billing|402/i.test(m)) return 'Key is valid, but the account has no credits. Top up in AI Studio → Billing.';
  if (/fetch failed|ENOTFOUND|network/i.test(m)) return 'No connection to Google. Check your internet.';
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 160);
}

function fillSelect(sel: HTMLSelectElement, models: ModelInfo[], current: string) {
  sel.innerHTML = '';
  const ids = new Set(models.map((m) => m.id));
  if (current && !ids.has(current)) sel.append(h('option', { value: current }, `${current}  (current)`));
  for (const m of models) sel.append(h('option', { value: m.id }, m.name === m.id ? m.id : `${m.name} — ${m.id}`));
  sel.value = current && (ids.has(current) || sel.querySelector(`option[value="${CSS.escape(current)}"]`)) ? current : models[0]?.id ?? '';
}

/**
 * Settings form: API key (masked, test, paste), Live model + locator model dropdowns filled
 * automatically from the models the key can access, voice, form of address, auto-approve.
 * Resolves with the saved config, or null if cancelled. `firstRun` requires a key and can't be cancelled.
 */
export function openSettings(cfg: AppConfig, firstRun = false): Promise<AppConfig | null> {
  document.querySelector('.settings')?.remove();
  return new Promise((resolve) => {
    const key = h('input', {
      type: 'password',
      spellcheck: 'false',
      autocomplete: 'off',
      placeholder: cfg.apiKey ? `Saved key ${mask(cfg.apiKey)} — leave empty to keep it` : 'Paste your Gemini API key',
    });
    const showBtn = h('button', { class: 'btn ghost', title: 'Show / hide key' }, iconEl('eye', 14));
    const pasteBtn = h('button', { class: 'btn ghost', title: 'Paste from clipboard' }, iconEl('copy', 14), ' PASTE');
    const testBtn = h('button', { class: 'btn ghost', title: 'Check the key and load its models' }, 'TEST');
    const status = h('div', { class: 'set-status' });
    const liveSel = h('select', { class: 'set-select' });
    const visionSel = h('select', { class: 'set-select' });
    // ---- Persona ----
    const personaSel = h('select', { class: 'set-select' });
    personaSel.append(
      h('option', { value: 'jarvis' }, 'J.A.R.V.I.S — male · calm British wit'),
      h('option', { value: 'friday' }, 'F.R.I.D.A.Y — female · warm, quick, Irish lilt'),
      h('option', { value: 'custom' }, 'Custom assistant…'),
    );
    personaSel.value = cfg.persona;
    const nameIn = h('input', { type: 'text', value: cfg.assistantName, spellcheck: 'false', placeholder: 'Assistant name' });
    const genderSel = h('select', { class: 'set-select' });
    genderSel.append(h('option', { value: 'male' }, 'Male'), h('option', { value: 'female' }, 'Female'));
    genderSel.value = cfg.gender;
    const personality = h('textarea', { class: 'set-area', rows: '2', spellcheck: 'false', placeholder: 'Personality: e.g. "Cheerful, sarcastic, speaks like a ship\'s captain"' });
    personality.value = cfg.personality;
    const voiceSel = h('select', { class: 'set-select' });
    const fillVoices = (keep?: string) => {
      const list = genderSel.value === 'female' ? FEMALE_VOICES : MALE_VOICES;
      voiceSel.innerHTML = '';
      for (const v of list) voiceSel.append(h('option', { value: v }, v));
      voiceSel.value = keep && list.includes(keep) ? keep : DEFAULT_VOICE[genderSel.value as 'male' | 'female'];
    };
    fillVoices(cfg.voice);
    const customRows: HTMLElement[] = [];
    const syncPersona = () => {
      const preset = PERSONA_PRESETS[personaSel.value as 'jarvis' | 'friday'];
      if (preset) {
        nameIn.value = preset.name;
        genderSel.value = preset.gender;
        fillVoices(preset.voice);
      }
      customRows.forEach((r) => (r.style.display = personaSel.value === 'custom' ? '' : 'none'));
    };
    personaSel.addEventListener('change', syncPersona);
    genderSel.addEventListener('change', () => fillVoices());

    // ---- Connections (MCP) ----
    const connList = h('div', { class: 'conn-list' }, 'Loading connectors…');
    const renderConns = (list: { name: string; ok: boolean; tools: number; error?: string }[]) => {
      connList.innerHTML = '';
      if (!list.length) connList.append(h('span', { class: 'conn-empty' }, 'No connectors yet — click EDIT to add GitHub, Gmail, Slack, smart home…'));
      for (const c of list) {
        const el = h('div', { class: `conn ${c.ok ? 'ok' : 'bad'}`, title: c.error ?? '' }, iconEl(c.ok ? 'success' : 'error', 13), ` ${c.name}`, h('b', {}, c.ok ? `${c.tools} tools` : 'failed'));
        connList.append(el);
      }
    };
    hud.mcp.status().then(renderConns).catch(() => renderConns([]));
    const editConns = h('button', { class: 'btn ghost', title: 'Open connectors file (mcp.json)' }, 'EDIT');
    const reloadConns = h('button', { class: 'btn ghost', title: 'Reconnect all connectors' }, 'RELOAD');
    const openLogs = h('button', { class: 'btn ghost', title: 'Open the error logs folder' }, 'OPEN LOGS');
    editConns.addEventListener('click', () => hud.mcp.open());
    reloadConns.addEventListener('click', async () => {
      connList.textContent = 'Reconnecting…';
      renderConns(await hud.mcp.reload());
      reconnectNeeded = true;
    });
    openLogs.addEventListener('click', () => hud.openLogs());
    let reconnectNeeded = false;
    const title = h('input', { type: 'text', value: cfg.userTitle, spellcheck: 'false', placeholder: 'sir' });
    const autoBox = h('input', { type: 'checkbox' });
    autoBox.checked = !!cfg.startWithWindows;
    const wakeBox = h('input', { type: 'checkbox' });
    wakeBox.checked = cfg.wakeWord !== false;
    const approve = h('input', { type: 'checkbox' });
    approve.checked = cfg.autoApprove;
    const cancel = h('button', { class: 'btn deny' }, 'CANCEL');
    const save = h('button', { class: 'btn approve' }, 'SAVE & RECONNECT');
    const error = h('div', { class: 'setup-error' });

    // Start with the saved choices so the form is usable even before models load.
    fillSelect(liveSel, [], cfg.model);
    fillSelect(visionSel, [], cfg.visionModel);

    const row = (label: string, ...els: Node[]) => h('label', { class: 'set-row' }, h('span', {}, label), h('div', { class: 'set-field' }, ...els));
    const card = h(
      'div',
      { class: 'setup settings', 'data-hit': true },
      h('div', { class: 'setup-title' }, firstRun ? 'J.A.R.V.I.S' : 'SETTINGS'),
      firstRun ? h('p', {}, 'Gemini API key required. Get one free at aistudio.google.com/apikey — it is stored encrypted on this PC only.') : null,
      row('API KEY', h('div', { class: 'setup-row' }, key, showBtn, pasteBtn, testBtn)),
      status,
      row('LIVE MODEL', liveSel),
      row('LOCATOR MODEL', visionSel),
      h('div', { class: 'set-section' }, 'PERSONA'),
      row('ASSISTANT', personaSel),
      (customRows[0] = row('NAME', nameIn)),
      (customRows[1] = row('GENDER', genderSel)),
      (customRows[2] = row('PERSONALITY', personality)),
      row('VOICE', voiceSel),
      row('ADDRESS ME AS', title),
      h('div', { class: 'set-section' }, 'CONNECTIONS'),
      row('CONNECTORS', h('div', { class: 'conn-box' }, connList, h('div', { class: 'conn-actions' }, editConns, reloadConns, openLogs))),
      h('label', { class: 'set-check' }, autoBox, h('span', {}, 'Start automatically with Windows (installed version)')),
      h('label', { class: 'set-check' }, wakeBox, h('span', {}, 'Wake on name: while asleep, listen offline for the assistant\'s name (no audio leaves this PC)')),
      h('label', { class: 'set-check' }, approve, h('span', {}, 'Run shell commands & file writes without asking (not recommended)')),
      error,
      h('div', { class: 'confirm-actions' }, firstRun ? null : cancel, save),
    );
    $('#modal').append(card);
    customRows.forEach((r) => (r.style.display = personaSel.value === 'custom' ? '' : 'none'));

    let loadedFor = '';
    let seq = 0;
    const loadModels = async (k: string) => {
      if (!k || k === loadedFor) return;
      const mine = ++seq;
      status.className = 'set-status busy';
      status.textContent = 'Checking key and loading models…';
      try {
        const list: ModelList = await hud.listModels(k);
        if (mine !== seq) return;
        loadedFor = k;
        fillSelect(liveSel, list.live, liveSel.value || cfg.model);
        fillSelect(visionSel, list.vision, visionSel.value || cfg.visionModel);
        status.className = 'set-status ok';
        status.textContent = `Key valid · ${list.live.length} live models · ${list.vision.length} locator models`;
      } catch (e) {
        if (mine !== seq) return;
        status.className = 'set-status bad';
        status.textContent = friendly(e);
      }
    };
    const currentKey = () => cleanKey(key.value) || cfg.apiKey;

    let debounce = 0;
    key.addEventListener('input', () => {
      error.textContent = '';
      key.classList.remove('bad');
      clearTimeout(debounce);
      const k = cleanKey(key.value);
      if (k.length >= 30) debounce = window.setTimeout(() => loadModels(k), 500);
    });
    key.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
    showBtn.addEventListener('click', () => {
      key.type = key.type === 'password' ? 'text' : 'password';
      key.focus();
    });
    pasteBtn.addEventListener('click', async () => {
      key.value = cleanKey(await hud.readClipboard());
      key.dispatchEvent(new Event('input'));
      key.focus();
    });
    testBtn.addEventListener('click', () => {
      loadedFor = '';
      loadModels(currentKey());
    });

    const close = (result: AppConfig | null) => {
      card.remove();
      resolve(result);
    };
    cancel.addEventListener('click', () => close(null));

    async function go() {
      const typed = cleanKey(key.value);
      if (typed && typed.length < 30) {
        key.classList.add('bad');
        error.textContent = 'That key looks too short. Copy the whole key from AI Studio.';
        return;
      }
      if (!typed && !cfg.apiKey) {
        key.classList.add('bad');
        error.textContent = 'Paste your API key first.';
        return;
      }
      try {
        const saved = await hud.setConfig({
          ...(typed ? { apiKey: typed } : {}),
          model: liveSel.value || cfg.model,
          visionModel: visionSel.value || cfg.visionModel,
          voice: voiceSel.value,
          userTitle: title.value.trim() || 'sir',
          persona: personaSel.value as AppConfig['persona'],
          assistantName: nameIn.value.trim() || 'Assistant',
          gender: genderSel.value as AppConfig['gender'],
          personality: personality.value.trim(),
          wakeWord: wakeBox.checked,
          startWithWindows: autoBox.checked,
          autoApprove: approve.checked,
        });
        close(reconnectNeeded ? { ...saved, _reconnect: true } as AppConfig : saved);
      } catch (e) {
        error.textContent = friendly(e);
      }
    }
    save.addEventListener('click', go);

    // Auto-fill the dropdowns from the saved key right away.
    if (cfg.apiKey) loadModels(cfg.apiKey);
    else if (cfg.keyIssue) {
      status.className = 'set-status bad';
      status.textContent = cfg.keyIssue;
    }
    setTimeout(() => (firstRun || !cfg.apiKey ? key : liveSel).focus(), 100);
  });
}
