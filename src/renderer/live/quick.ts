/**
 * Everyday commands understood instantly, without any AI model: English and Roman Urdu/Hindi.
 * Only whole, unambiguous commands match; everything else goes to the model.
 */
import { hud } from '../bridge';
import { ownCommand } from './own';
import { urduCommand } from './urdu';

export interface Quick { call?: { name: string; args: Record<string, unknown> }; say?: string | ((result: any) => string); control?: 'stop' | 'sleep' | 'settings' | 'memory' | 'learn' | 'voice' | 'watch' | 'unwatch'; name?: string }

export const SITES: Record<string, string> = {
  youtube: 'https://www.youtube.com', google: 'https://www.google.com', gmail: 'https://mail.google.com', facebook: 'https://www.facebook.com',
  instagram: 'https://www.instagram.com', twitter: 'https://x.com', x: 'https://x.com', linkedin: 'https://www.linkedin.com', github: 'https://github.com',
  whatsapp: 'https://web.whatsapp.com', chatgpt: 'https://chatgpt.com', maps: 'https://www.google.com/maps', 'google maps': 'https://www.google.com/maps',
  amazon: 'https://www.amazon.com', wikipedia: 'https://www.wikipedia.org', netflix: 'https://www.netflix.com',
};

const FILLER = /\b(please|plz|kindly|zara|jarvis|friday|hey|ok|okay|can you|could you|would you|for me|now|yaar|bhai|mere liye|the app|app)\b/g;
const tidy = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}:%+ ]+/gu, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim();

const media = (action: string, steps?: number): Quick => ({ call: { name: 'media_control', args: { action, ...(steps ? { steps } : {}) } } });
/** What the notifications say, in one breath. */
const sayNotes = (r: any) => {
  const list: any[] = r?.notifications ?? [];
  if (!list.length) return r?.note && /cannot/.test(r.note) ? r.note : 'No new notifications.';
  const top = list.slice(0, 3).map((n) => `${n.app}, ${n.from}${n.text ? `: ${String(n.text).slice(0, 80)}` : ''}`).join('. ');
  return `${list.length === 1 ? 'One notification' : `${list.length} notifications`}. ${top}.`;
};
const keys = (k: string, say = ''): Quick => ({ call: { name: 'press_keys', args: { keys: k } }, say });
/** Tab keys belong to the browser, even when another window is in front. */
const tabKeys = (k: string): Quick => ({ call: { name: 'press_keys', args: { keys: k, browser: true } } });

const flip = (device: 'wifi' | 'bluetooth', on: boolean): Quick => ({ call: { name: 'switch_device', args: { device, value: on ? 'on' : 'off' } }, say: `${device === 'wifi' ? 'Wi-Fi' : 'Bluetooth'} is ${on ? 'on' : 'off'}.` });
const light = (value: string): Quick => ({ call: { name: 'switch_device', args: { device: 'brightness', value } }, say: (r) => `Brightness ${r?.brightness ?? value} percent.` });
const radio = (s: string) => (/blue/.test(s) ? 'bluetooth' : 'wifi');
const RADIO = '(wi ?fi|bluetooth|blue tooth)';

const RULES: [RegExp, (m: RegExpMatchArray) => Quick][] = [
  [/^(stop|cancel|ruko|ruk jao|bas|bas karo|chup|quiet|shut up|stop it|rehne do)$/, () => ({ control: 'stop' })],
  [/^(go to sleep|sleep|stand by|so jao)$/, () => ({ control: 'sleep' })],
  [/^(please )?(watch|keep (an )?eye on|monitor|keep watching) (my|the) screen( please| for me)?$|^(meri )?screen (dekhte raho|par nazar rakho|watch karo)$/, () => ({ control: 'watch' })],
  [/^(please )?(stop|don't|do not) (watching|monitoring|looking at) (my|the) screen$|^(meri )?screen (mat dekho|dekhna band karo)$/, () => ({ control: 'unwatch' })],
  [/^(turn )?(the )?(volume|sound) up$|^(increase|raise) (the )?(volume|sound)$|^louder$|^(awaz|awaaz|volume) (barhao|barha do|tez karo|zyada karo)$/, () => media('volume_up')],
  [/^(turn )?(the )?(volume|sound) down$|^(decrease|lower|reduce) (the )?(volume|sound)$|^quieter$|^(awaz|awaaz|volume) (kam karo|kam kar do|ahista karo)$/, () => media('volume_down')],
  [/^(un)?mute( the sound| sound| it)?$|^(awaz|awaaz) (band karo|band kar do|kholo)$/, () => media('mute')],
  [/^(play|pause|resume)( the)?( music| song| video| it)?$|^(gana|video) (chalao|roko)$/, () => media('play_pause')],
  [/^(next|skip)( song| track| video)?$|^(agla|agli)( gana| video)?$/, () => media('next')],
  [/^previous( song| track| video)?$|^pichla( gana)?$/, () => media('previous')],
  [/^scroll( it)? down$|^(page )?down$|^neeche( karo| jao)?$|^nichay( karo| jao)?$/, () => ({ call: { name: 'mouse_scroll', args: { amount: 6 } } })],
  [/^scroll( it)? up$|^(page )?up$|^(upar|ooper)( karo| jao)?$/, () => ({ call: { name: 'mouse_scroll', args: { amount: -6 } } })],
  [new RegExp(`^(?:turn |switch |put )?(on|off) (?:the |my )?${RADIO}$`), (m) => flip(radio(m[2]), m[1] === 'on')],
  [new RegExp(`^(?:turn |switch |put )?(?:the |my )?${RADIO} (on|off)$`), (m) => flip(radio(m[1]), m[2] === 'on')],
  [new RegExp(`^(enable|disable|connect|disconnect) (?:the |my )?${RADIO}$`), (m) => flip(radio(m[2]), !m[1].startsWith('dis'))],
  [new RegExp(`^${RADIO} (band|on|off|chalu|chala|khol) ?(karo|kar do|do)?$`), (m) => flip(radio(m[1]), !/band|off/.test(m[2]))],
  [/^(increase|raise|turn up) (the )?(screen )?brightness$|^(screen )?brightness (up|barhao|barha do|zyada karo)$/, () => light('up')],
  [/^(decrease|lower|reduce|turn down) (the )?(screen )?brightness$|^(screen )?brightness (down|kam karo|kam kar do)$/, () => light('down')],
  [/^(?:set )?(?:the )?(?:screen )?brightness (?:to )?(\d+)(?: ?%| percent)?$/, (m) => light(m[1])],
  [/^((do i have|are there|any|read|check|show|what are)( me)? )?((any|my|the|new|latest) )*(notifications?|alerts)( (please|for me))?$|^(koi |meri )?(notification|notifications|alerts?)( (hai|hain|aya|aaya|aayi|aai|parho|batao|sunao|check karo|dikhao))+$/, () => ({ call: { name: 'read_notifications', args: {} }, say: sayNotes })],
  [/^lock( the| my| this)?( pc| computer| screen| laptop)?$|^(pc|computer|screen|laptop) lock karo$/, () => ({ call: { name: 'system_power', args: { action: 'lock' } }, say: 'Locking the screen.' })],
  [/^(go )?back$|^wapas( jao)?$|^peeche( jao)?$/, () => keys('alt+left')],
  [/^(go )?forward$|^aage( jao)?$/, () => keys('alt+right')],
  [/^(next|agla|agli) tab$|^(go to |switch to )?(the )?next tab$/, () => tabKeys('ctrl+tab')],
  [/^(previous|pichla|pichli|last) tab$|^(go to |switch to )?(the )?previous tab$/, () => tabKeys('ctrl+shift+tab')],
  [/^(?:go to |switch to |open )?tab (?:number )?([1-8])$|^(?:go to |switch to )?(?:the )?(first|second|third|fourth|fifth) tab$/, (m) => tabKeys(`ctrl+${m[1] ?? { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 }[m[2] as 'first']}`)],
  [/^(reopen|restore|open)( the)? (closed|last closed) tab$/, () => tabKeys('ctrl+shift+t')],
  [/^zoom in$|^(make it|make the page) bigger$|^bara karo$/, () => keys('ctrl+=')],
  [/^zoom out$|^(make it|make the page) smaller$|^chota karo$/, () => keys('ctrl+-')],
  [/^(reset|normal) zoom$|^zoom (reset|normal|100%?)$/, () => keys('ctrl+0')],
  [/^(go )?full ?screen$|^exit full ?screen$/, () => keys('f11')],
  [/^(scroll|go) to (the )?top$|^(sab se )?upar (jao|le jao)$/, () => keys('ctrl+home')],
  [/^(scroll|go) to (the )?bottom$|^(scroll|go) to (the )?end$|^(sab se )?neeche (jao|le jao)$/, () => keys('ctrl+end')],
  [/^scroll down (a lot|more|fast)$|^(bohat|zyada) neeche( karo)?$/, () => ({ call: { name: 'mouse_scroll', args: { amount: 15 } } })],
  [/^scroll up (a lot|more|fast)$|^(bohat|zyada) upar( karo)?$/, () => ({ call: { name: 'mouse_scroll', args: { amount: -15 } } })],
  [/^scroll down (a (little|bit)|slowly)$|^thora neeche( karo)?$/, () => ({ call: { name: 'mouse_scroll', args: { amount: 2 } } })],
  [/^scroll up (a (little|bit)|slowly)$|^thora upar( karo)?$/, () => ({ call: { name: 'mouse_scroll', args: { amount: -2 } } })],
  [/^scroll (down|up) (\d{1,2})( times)?$/, (m) => ({ call: { name: 'mouse_scroll', args: { amount: (m[1] === 'up' ? -3 : 3) * Number(m[2]) } } })],
  [/^scroll (right|left)$/, (m) => ({ call: { name: 'mouse_scroll', args: { amount: m[1] === 'left' ? -6 : 6, direction: 'horizontal' } } })],
  [/^(snap|move|put)( the| this)?( window| app)? (to the )?left$/, () => keys('win+left')],
  [/^(snap|move|put)( the| this)?( window| app)? (to the )?right$/, () => keys('win+right')],
  [/^close (this|the) (window|app|program)$|^close it$|^(yeh|ye) band karo$/, () => keys('alt+f4')],
  [/^redo( that| it)?$/, () => keys('ctrl+y')],
  [/^cut( that| it| this)?$/, () => keys('ctrl+x')],
  [/^(new|open( a)? new) tab$|^(naya|nayi) tab( kholo)?$/, () => keys('ctrl+t')],
  [/^close (this |the )?tab$|^tab band karo$/, () => tabKeys('ctrl+w')],
  [/^(refresh|reload)( the page| page)?$/, () => keys('f5')],
  [/^copy( that| it| this)?$/, () => keys('ctrl+c')],
  [/^paste( that| it| this)?$/, () => keys('ctrl+v')],
  [/^undo( that| it)?$/, () => keys('ctrl+z')],
  [/^save( it| this| the file)?$/, () => keys('ctrl+s')],
  [/^select all$/, () => keys('ctrl+a')],
  [/^press enter$|^enter$/, () => keys('enter')],
  [/^(show (the )?desktop|minimi[sz]e (everything|all))$|^sab (band|chota) karo$/, () => keys('win+d')],
  [/^minimi[sz]e( it| this| the window)?$/, () => keys('win+down')],
  [/^maximi[sz]e( it| this| the window)?$/, () => keys('win+up')],
  [/^(switch window|switch app)$/, () => keys('alt+tab')],
  [/^(what(s| is) the time|what time is it|time|time kya hai|kya time hua hai|kitne baje hain)$/, () => ({ say: `It's ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` })],
  [/^(what(s| is) (the|todays) date|what day is it|todays date|aaj kya tareekh hai|aaj kya din hai)( today)?$/, () => ({ say: `Today is ${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}.` })],
];

const OPEN = /^(?:open|launch|start|run)(?: up)? (.+)$|^(.+?) (?:kholo|khol do|kholdo|open karo|open kar do|chalao|chala do)$/;
const CLOSE = /^(?:close|quit|exit) (.+)$|^(.+?) (?:band karo|band kar do|close karo|close kar do)$/;
const TIMER = /^(?:set |start )?(?:a )?timer (?:for |of )?(\d+) (second|minute|min|hour)s?$|^(?:set |start )?(?:a )?(\d+) (second|minute|min|hour)s? timer$|^(\d+) (second|minute|min|ghante|hour)s? (?:ka|ki) timer(?: lagao| laga do)?$/;

export async function quickCommand(text: string): Promise<Quick | null> {
  text = urduCommand(text) ?? text;
  const own = ownCommand(text);
  if (own) return own;
  const t = tidy(text).replace(/^(open|launch|start) (the |my )?(browser|chrome|google chrome|edge) (and|then|and then) (?=open |go to )|^(browser|chrome) (kholo|khol kar|khol ke|open karo|open kar ke|open karke) (aur )?/, '').replace(/^go to (?=\w+$)/, 'open ');
  if (!t || t.length > 60) return null;
  for (const [re, make] of RULES) {
    const m = t.match(re);
    if (m) return make(m);
  }
  const tm = t.match(TIMER);
  if (tm) {
    const n = Number(tm[1] ?? tm[3] ?? tm[5]), unit = (tm[2] ?? tm[4] ?? tm[6]).replace('min', 'minute').replace('minuteute', 'minute').replace('ghante', 'hour');
    const seconds = n * (unit === 'second' ? 1 : unit === 'hour' ? 3600 : 60);
    return { call: { name: 'set_timer', args: { seconds, label: `${n} ${unit} timer` } }, say: `${n} ${unit}${n === 1 ? '' : 's'}, starting now.` };
  }
  const name = (m: RegExpMatchArray | null) => (m?.[1] ?? m?.[2] ?? '').replace(/^(the|my) /, '').trim();
  const simple = (s: string) => s && s.split(' ').length <= 3 && !/\b(and|then|aur|phir|in|on|first|second|last|link|file|button)\b/.test(s);
  const open = name(t.match(OPEN));
  if (simple(open)) {
    const app = await hud.matchApp(open).catch(() => null);
    if (app) return { call: { name: 'open_app', args: { name: app } }, say: `Opening ${open}.` };
    if (SITES[open]) return { call: { name: 'open_url', args: { url: SITES[open] } }, say: `Opening ${open}.` };
  }
  const close = name(t.match(CLOSE));
  if (simple(close) && !/^(this|it|that|window|yourself|everything|all)$/.test(close)) {
    const app = await hud.matchApp(close).catch(() => null);
    if (app) return { call: { name: 'window_control', args: { target: close, action: 'close' } }, say: `Closing ${close}.` };
  }
  return null;
}
