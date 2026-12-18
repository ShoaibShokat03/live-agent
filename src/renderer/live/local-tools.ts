/**
 * The small set of tools a local model works with. Each maps onto one of JARVIS's full tools.
 * Short on purpose: a small model chooses better from 20 plain tools than from 80 detailed ones,
 * and the whole list has to be read by the model before its first answer.
 */
import type { JSONSchema, LocalToolSchema } from '../../shared/types';
import { SITES } from './quick';

type Call = { name: string; args: Record<string, unknown> };
interface LocalTool { schema: LocalToolSchema; to: (a: any) => Call }

const S = (description: string): JSONSchema => ({ type: 'string', description });
const E = (...values: string[]): JSONSchema => ({ type: 'string', enum: values });

function tool(name: string, description: string, properties: Record<string, JSONSchema>, required: string[], to: LocalTool['to']): LocalTool {
  return { schema: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }, to };
}

/** "youtube" + "imran khan songs" -> the site's own results page. */
export function siteUrl(site = '', search = ''): string {
  const s = site.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '').trim();
  const key = s.replace(/\.(com|org)$/, '');
  const q = encodeURIComponent(search);
  if (search) {
    if (key === 'youtube') return `https://www.youtube.com/results?search_query=${q}`;
    if (key === 'amazon') return `https://www.amazon.com/s?k=${q}`;
    if (key === 'wikipedia') return `https://en.wikipedia.org/w/index.php?search=${q}`;
    if (key === 'maps' || key === 'google maps') return `https://www.google.com/maps/search/${q}`;
    if (key === 'github') return `https://github.com/search?q=${q}`;
    return `https://www.google.com/search?q=${s && key !== 'google' && s.includes('.') ? encodeURIComponent(`site:${s} `) : ''}${q}`;
  }
  if (SITES[key]) return SITES[key];
  return /^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(s) ? site : `https://www.google.com/search?q=${encodeURIComponent(site)}`;
}

const TOOLS: LocalTool[] = [
  tool('open_app', 'Open a program, file or folder.', { name: S('App name or path') }, ['name'], (a) => ({ name: 'open_app', args: { name: a.name } })),
  tool('search_web', 'Find information on the internet: news, weather, prices, scores, anything recent or that you do not know. Then answer from the results in one or two sentences.', { query: S('What to search for, in English') }, ['query'], (a) => ({ name: 'web_search', args: { query: a.query } })),
  tool('open_website', 'Open a website for the user to see, or search on it. To find an answer yourself, use search_web instead.', { site: S('e.g. youtube, google, bbc.com'), search: S('Words to search for') }, ['site'], (a) => ({ name: 'open_url', args: { url: siteUrl(a.site, a.search) } })),
  tool('click', 'Click a button, link, tab or text on screen. Give its [number] from the screen list when there is one (fastest), otherwise its visible name.', { number: { type: 'integer', description: 'Number from the screen list' }, target: S('Visible name'), action: E('click', 'double_click', 'right_click') }, [], (a) => a.number ? { name: 'click_number', args: { number: a.number, action: a.action ?? 'click' } } : ({ name: 'click_text', args: a })),
  tool('type_text', 'Type text. Give the box [number] from the screen list, or field for a named input box, or neither to type at the cursor.', { text: S('Text'), number: { type: 'integer', description: 'Input box number from the screen list' }, field: S('Name of the input box'), enter: { type: 'boolean', description: 'Press Enter after' } }, ['text'], (a) =>
    a.number ? { name: 'type_number', args: { number: a.number, text: a.text, submit: !!a.enter } } : a.field ? { name: 'type_into', args: { field: a.field, text: a.text, submit: !!a.enter } } : { name: 'type_text', args: { text: a.text, press_enter: !!a.enter } }),
  tool('draw', 'Draw in Paint or the drawing app in front. Make a picture with several calls: your own lines (path), shapes with outline and fill colours, and fill_at to pour colour into an area. Coordinates are 0-100 across and down the page; a path from x 0 to x 100 splits the page, e.g. the horizon, then fill_at the sky and the ground.', { shape: E('line', 'circle', 'square', 'rectangle', 'triangle', 'star', 'heart', 'house', 'smiley', 'sun', 'tree', 'arrow'), color: S('Outline colour, e.g. red'), fill: S('Fill colour, e.g. yellow'), size: E('small', 'medium', 'large'), where: E('center', 'left', 'right', 'top', 'bottom', 'top_left', 'top_right', 'bottom_left', 'bottom_right'), path: S('Your own lines instead of a shape: x,y points 0-100, e.g. "0,60 30,40 60,55 100,45"; strokes separated by |'), fill_at: S('Pour the fill colour at these x,y points (0-100) without drawing, e.g. "50,10" for the sky') }, [], (a) => ({ name: 'draw', args: a })),
  tool('press_keys', 'Press a shortcut, e.g. ctrl+s.', { keys: S('Keys') }, ['keys'], (a) => ({ name: 'press_keys', args: { keys: String(a.keys).toLowerCase().replace(/\s+/g, '') } })),
  tool('scroll', 'Scroll the app in front.', { direction: E('up', 'down', 'left', 'right', 'top', 'bottom'), amount: E('little', 'normal', 'lot') }, ['direction'], (a) => {
    if (a.direction === 'top' || a.direction === 'bottom') return { name: 'press_keys', args: { keys: a.direction === 'top' ? 'ctrl+home' : 'ctrl+end' } };
    const n = { little: 2, normal: 6, lot: 15 }[a.amount as 'normal'] ?? 6;
    return { name: 'mouse_scroll', args: { amount: /up|left/.test(a.direction) ? -n : n, ...(/left|right/.test(a.direction) ? { direction: 'horizontal' } : {}) } };
  }),
  tool('browser', 'Browser actions in the browser in front.', { action: E('back', 'forward', 'reload', 'new_tab', 'close_tab', 'next_tab', 'previous_tab', 'reopen_tab', 'zoom_in', 'zoom_out', 'find_on_page', 'address_bar') }, ['action'], (a) => ({
    name: 'press_keys',
    args: { keys: ({ back: 'alt+left', forward: 'alt+right', reload: 'f5', new_tab: 'ctrl+t', close_tab: 'ctrl+w', next_tab: 'ctrl+tab', previous_tab: 'ctrl+shift+tab', reopen_tab: 'ctrl+shift+t', zoom_in: 'ctrl+=', zoom_out: 'ctrl+-', find_on_page: 'ctrl+f', address_bar: 'ctrl+l' } as Record<string, string>)[String(a.action)] ?? 'f5', browser: true },
  })),
  tool('read_screen', 'Read the buttons, fields and text of the window in front.', {}, [], () => ({ name: 'read_screen', args: {} })),
  tool('look', 'Look at a screenshot. Only for pictures or colours; otherwise use read_screen.', {}, [], () => ({ name: 'look_at_screen', args: {} })),
  tool('show_user', 'When the user asks where something is or how to do it: circle it on their screen with a short hint.', { target: S('Visible name'), hint: S('Hint') }, ['target', 'hint'], (a) => ({ name: 'guide_user', args: a })),
  tool('window', 'Control an open app window.', { app: S('App'), action: E('focus', 'minimize', 'maximize', 'restore', 'close') }, ['app', 'action'], (a) => ({ name: 'window_control', args: { target: a.app, action: a.action } })),
  tool('media', 'Volume and media keys.', { action: E('volume_up', 'volume_down', 'mute', 'play_pause', 'next', 'previous') }, ['action'], (a) => ({ name: 'media_control', args: a })),
  tool('find_files', 'Find files on this PC by name.', { name: S('Part of the file name') }, ['name'], (a) => ({ name: 'find_files', args: { name: a.name, limit: 8 } })),
  tool('switch', 'Turn Wi-Fi or Bluetooth on or off, or change screen brightness.', { device: E('wifi', 'bluetooth', 'brightness'), value: S('on, off, up, down or 0-100') }, ['device', 'value'], (a) => ({ name: 'switch_device', args: { device: a.device, value: String(a.value) } })),
  tool('power', 'Lock, sleep, restart or shut down the PC.', { action: E('lock', 'sleep', 'restart', 'shutdown') }, ['action'], (a) => ({ name: 'system_power', args: { action: a.action } })),
  tool('pc_status', 'Read battery, Wi-Fi, disks and connected devices.', {}, [], () => ({ name: 'device_status', args: {} })),
  tool('run_command', 'Run a PowerShell command, only when the user asks for a command. Never for things outside this PC.', { command: S('Command') }, ['command'], (a) => ({ name: 'run_command', args: { command: a.command } })),
  tool('set_timer', 'Start a timer.', { minutes: { type: 'number' }, label: S('Label') }, ['minutes'], (a) => ({ name: 'set_timer', args: { seconds: Math.max(1, Math.round(Number(a.minutes) * 60)), label: a.label || 'Timer' } })),
  tool('remember', 'Save a fact about the user, or kind rule: how you should behave from now on.', { fact: S('Full sentence, e.g. The user\'s car is red'), kind: E('fact', 'rule') }, ['fact'], (a) => ({ name: 'remember', args: { fact: a.fact, kind: a.kind || 'fact' } })),
  tool('recall', 'Search your memory: facts about the user, learned documents, past conversations.', { query: S('What to look for') }, ['query'], (a) => ({ name: 'recall', args: { query: a.query ?? '' } })),
  tool('forget', 'Delete one saved memory.', { what: S('Which memory') }, ['what'], (a) => ({ name: 'forget', args: { what: a.what } })),
  tool('learn_file', 'Read a PDF, Word or text file into your memory.', { file: S('File path') }, ['file'], (a) => ({ name: 'learn', args: { file: a.file } })),
  tool('notifications', 'Read the notifications on this PC: messages, calls, mail, reminders.', { only_important: { type: 'boolean' } }, [], (a) => ({ name: 'read_notifications', args: { only_important: !!a.only_important } })),
  tool('my_settings', 'Change YOUR OWN settings: your model, voice, name, tone, humour, character, speed, answer length.', { setting: E('engine', 'local_model', 'voice', 'persona', 'name', 'personality', 'tone', 'humor', 'energy', 'backstory', 'call_me', 'speaking_speed', 'reply_length', 'creativity', 'thinking', 'context_size', 'cursor_speed', 'wake_word'), value: S('New value, e.g. faster, on, offline') }, ['setting'], (a) => ({ name: 'my_settings', args: { setting: a.setting, ...(a.value ? { value: String(a.value) } : {}) } })),
];

const byName = new Map(TOOLS.map((t) => [t.schema.function.name, t]));
export const localSchemas = TOOLS.map((t) => t.schema);

/** Turn the model's call into a real tool call. null = it invented a tool. */
export function toRealCall(name: string, args: Record<string, unknown>): Call | null {
  const t = byName.get(name);
  return t ? t.to(args ?? {}) : null;
}