/** Urdu wording for the instant answers, so someone speaking Urdu is answered in Urdu. */

const ROMAN = /\b(kholo|khol do|band karo|band kar do|karo|kar do|likho|likh do|chalao|chala do|lagao|laga do|dikhao|batao|batain|kya|hai|hain|kaise|kahan|kitne|mujhe|mera|meri|mere|nahi|acha|shukriya|dhoondo|yaad|jao|suno|bolo|aap|tum|salam|assalam)\b/gi;
export const isUrdu = (t: string) => /[؀-ۿ]/.test(t) || (t.match(ROMAN) ?? []).length >= (t.split(/\s+/).length > 4 ? 2 : 1);

type Say = (m: RegExpMatchArray, f: boolean) => string;
const UNIT: Record<string, string> = { second: 'سیکنڈ', minute: 'منٹ', hour: 'گھنٹے' };
const LINES: [RegExp, Say][] = [
  [/^Opening (.+)\.$/, (m, f) => `${m[1]} کھول ${f ? 'رہی' : 'رہا'} ہوں۔`],
  [/^Closing (.+)\.$/, (m, f) => `${m[1]} بند کر ${f ? 'رہی' : 'رہا'} ہوں۔`],
  [/^(\d+) (second|minute|hour)s?, starting now\.$/, (m) => `${m[1]} ${UNIT[m[2]]} کا ٹائمر شروع۔`],
  [/^It's (\d+):(\d+)/, (m) => (m[2] === '00' ? `${m[1]} بجے ہیں۔` : `${m[1]} بج کر ${Number(m[2])} منٹ ہوئے ہیں۔`)],
  [/^Here are the results for (.+)\.$/, (m) => `${m[1]} کے نتائج یہ رہے۔`],
  [/^(I'll remember that|Good to know)/, (_m, f) => `ٹھیک ہے، میں یاد ${f ? 'رکھوں گی' : 'رکھوں گا'}۔`],
  [/^Understood\. I will do that/, (_m, f) => `سمجھ ${f ? 'گئی' : 'گیا'}، آئندہ ایسا ہی ${f ? 'کروں گی' : 'کروں گا'}۔`],
  [/^I already have that saved/, () => 'یہ مجھے پہلے سے یاد ہے۔'],
  [/^Updated\./, () => 'ٹھیک ہے، پرانی بات بدل دی ہے۔'],
  [/^Forgotten/, (_m, f) => `ٹھیک ہے، میں بھول ${f ? 'گئی' : 'گیا'}۔`],
  [/^Sorry/, () => 'معذرت، یہ نہیں ہو سکا۔'],
  [/^Typed it/, () => 'لکھ دیا ہے۔'],
  [/^Clicked/, () => 'کلک کر دیا ہے۔'],
  [/^Timer started/, () => 'ٹائمر شروع ہو گیا ہے۔'],
  [/^Here it is/, () => 'یہ رہا۔'],
  [/^(Wi-Fi|Bluetooth) is (on|off)/, (m) => `${m[1] === 'Wi-Fi' ? 'وائی فائی' : 'بلوٹوتھ'} ${m[2] === 'on' ? 'چل گیا ہے' : 'بند ہو گیا ہے'}۔`],
  [/^Brightness (\d+)/, (m) => `روشنی ${m[1]} فیصد ہے۔`],
  [/^Locking/, (_m, f) => `سکرین لاک کر ${f ? 'رہی' : 'رہا'} ہوں۔`],
  [/^I did not do that/, () => 'معذرت، یہ کام نہیں ہوا۔ ذرا دوسرے لفظوں میں کہیں۔'],
  [/^Done/, () => 'ہو گیا۔'],
];

export function urduFor(say: string, gender: 'male' | 'female'): string {
  for (const [re, make] of LINES) {
    const m = say.match(re);
    if (m) return make(m, gender === 'female');
  }
  return say;
}

// ---------- Everyday commands in Urdu letters ----------
const APPS: Record<string, string> = {
  'نوٹ پیڈ': 'notepad', کروم: 'chrome', کیلکولیٹر: 'calculator', یوٹیوب: 'youtube', گوگل: 'google', 'واٹس ایپ': 'whatsapp', 'فیس بک': 'facebook',
  ورڈ: 'word', ایکسل: 'excel', 'جی میل': 'gmail', پینٹ: 'paint', کیمرہ: 'camera', سیٹنگز: 'settings', براؤزر: 'browser', ایج: 'edge',
};
const NUMBERS: Record<string, number> = { ایک: 1, دو: 2, تین: 3, چار: 4, پانچ: 5, چھ: 6, سات: 7, آٹھ: 8, نو: 9, دس: 10, پندرہ: 15, بیس: 20, تیس: 30 };

/** How many letters differ. */
function apart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
/** Speech recognition misspells names ("نور پیٹ" for "نوٹ پیڈ"); short names must match exactly or nearly. */
function appIn(said: string): string | null {
  const best = Object.entries(APPS).map(([ur, en]) => ({ en, d: apart(said, ur), max: ur.length >= 6 ? 2 : ur.length >= 4 ? 1 : 0 })).sort((a, b) => a.d - b.d)[0];
  return best.d <= best.max ? best.en : null;
}

/** "نوٹ پیڈ کھول دو" -> "notepad kholo", so it runs at once without the AI model. null = not a simple command. */
export function urduCommand(text: string): string | null {
  const t = text.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/[\u064b-\u065f۔،؟!.?,]/g, '').replace(/\s+/g, ' ').trim();
  if (!/[\u0600-\u06ff]/.test(t) || t.split(' ').length > 8) return null;
  // "Open the browser and open YouTube": a site opens the browser by itself.
  const site = t.match(/^(?:براؤزر|براوزر|کروم|گوگل کروم) (?:کو )?(?:کھول|اوپن) ?(?:کر کے|کرکے|کرو|کر|کے) (?:اور |پھر )?(.+)$/);
  if (site) return urduCommand(site[1]);
  const radio = t.match(/^(?:میرا |میری )?(وا?ئی? ?فائی?|وای فای|بلو ?ٹو?تھ) (?:کو )?(بند|آف|اوف|آن|اون|چلا|کھول|چالو) ?(?:کرو|کر ?دو|کریں|کر دیں|دو)$/);
  if (radio) return `${/^و/.test(radio[1]) ? 'wifi' : 'bluetooth'} ${/بند|آف|اوف/.test(radio[2]) ? 'off' : 'on'}`;
  const open = t.match(/^(.+?) (?:کو )?(?:کھولو|کھول ?دو|کھولیں|کھول دیں|کھولدو|کولو|کونو|کھولوں|چلاؤ|چلا دو|اوپن کرو)$/);
  const said = open?.[1] ?? t.match(/^(?:اوپن|اوپین) (.+)$/)?.[1];
  const app = said && appIn(said);
  if (app) return app + ' kholo';
  const close = t.match(/^(.+?) (?:کو )?(?:بند?|بن) ?(?:کرو|کر ?دو|کریں|کر دیں|کردو)$/);
  const shut = close && appIn(close[1]);
  if (shut) return shut + ' band karo';
  if (/^(آواز|والیوم|آباز|اواز) (تھوڑی )?(کم|قم|ہلکی|آہستہ) ?(کرو|کر ?دو|کریں|کر دیں)$/.test(t)) return 'awaz kam karo';
  if (/^(آواز|والیوم|آباز|اواز) (تھوڑی )?(بڑھاؤ|بڑھا دو|زیادہ کرو|تیز کرو|تیز کر دو|اونچی کرو)$/.test(t)) return 'awaz barhao';
  if (/^(رکو|رک جاؤ|بس|بس کرو|چپ|خاموش|رہنے دو)$/.test(t)) return 'ruko';
  if (/^(کتنے بجے ہیں|ٹائم کیا ہوا ہے|کیا ٹائم ہوا ہے|کیا وقت ہوا ہے|وقت کیا ہوا ہے)$/.test(t)) return 'kitne baje hain';
  const timer = t.match(/^(\S+) (سیکنڈ|منٹ|منیٹ|گھنٹے|گھنٹہ) (?:کا|کے لیے) (\S+) (?:ل\S+( دو)?|سیٹ کرو|شروع کرو)$/);
  const n = timer && (Number(timer[1]) || NUMBERS[timer[1]]);
  if (timer && n && apart(timer[3], 'ٹائمر') <= 4) return n + (timer[2] === 'سیکنڈ' ? ' second' : timer[2].startsWith('من') ? ' minute' : ' hour') + ' ka timer lagao';
  return null;
}
