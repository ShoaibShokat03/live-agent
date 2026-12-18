import { obj, type ToolDef } from './registry';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function htmlToText(html: string) {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '';
  const text = html
    .replace(/<(script|style|noscript|svg|head|nav|footer)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e: string) =>
      e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITIES[e] ?? m,
    )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return { title, text };
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const plain = (html: string) => htmlToText(html).text.replace(/\s+/g, ' ').trim();

interface Hit {
  title: string;
  snippet: string;
  url: string;
}

/** Public, keyless services. Search pages that block programs (DuckDuckGo, Bing's normal page) are not used. */
const APP_UA = 'JARVIS-desktop-assistant/0.1 (personal voice assistant)';
const get = (url: string, ua = UA) => fetch(url, { headers: { 'user-agent': ua, 'accept-language': 'en-US,en' }, signal: AbortSignal.timeout(9000) });
const tag = (x: string, name: string) => plain(x.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') ?? '');
const rss = (xml: string): Hit[] => [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => ({ title: tag(m[1], 'title'), snippet: tag(m[1], 'description'), url: tag(m[1], 'link') }));

const WMO: Record<number, string> = { 0: 'clear sky', 1: 'mostly clear', 2: 'partly cloudy', 3: 'cloudy', 45: 'fog', 48: 'fog', 51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 80: 'rain showers', 81: 'rain showers', 82: 'heavy showers', 95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with hail' };

async function weather(query: string) {
  const place = query.replace(/\b(what('s| is)|the|weather|forecast|temperature|today|now|right now|tomorrow|this week|like|current|in|of|for|at|how|is|it|mausam|aaj|kal)\b|[?.,]/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!place) throw new Error('Which city? Say for example: weather in Lahore.');
  const geo: any = await (await get(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1`)).json();
  const g = geo?.results?.[0];
  if (!g) throw new Error(`I could not find a place called ${place}.`);
  const tomorrow = /tomorrow|kal/i.test(query);
  const w: any = await (await get(`https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&timezone=auto&forecast_days=2`)).json();
  const d = tomorrow ? 1 : 0;
  const day = `${tomorrow ? 'Tomorrow' : 'Today'} ${Math.round(w.daily.temperature_2m_min[d])} to ${Math.round(w.daily.temperature_2m_max[d])}°C, ${WMO[w.daily.weather_code[d]] ?? 'mixed'}, ${w.daily.precipitation_probability_max[d] ?? 0}% chance of rain.`;
  const now = tomorrow ? '' : `Now ${Math.round(w.current.temperature_2m)}°C and ${WMO[w.current.weather_code] ?? 'mixed'}, humidity ${w.current.relative_humidity_2m}%. `;
  return { answer: `${g.name}, ${g.country}: ${now}${day}`, source: 'open-meteo.com' };
}

async function news(query: string): Promise<Hit[]> {
  const q = query.replace(/\b(latest|today'?s?|news|headlines|khabar|khabrein|about|on|the|what is|what's|tell me)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const url = q ? `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-PK&gl=PK&ceid=PK:en` : 'https://news.google.com/rss?hl=en-PK&gl=PK&ceid=PK:en';
  return rss(await (await get(url)).text()).map((h) => ({ ...h, snippet: '' }));
}

async function wiki(query: string): Promise<Hit[]> {
  const r: any = await (await get(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=3`, APP_UA)).json();
  return (r?.query?.search ?? []).map((s: any) => ({ title: s.title, snippet: plain(s.snippet), url: `https://en.wikipedia.org/wiki/${encodeURIComponent(s.title)}` }));
}

const STOP = new Set('a an the is are was of in on at to for and or what who when where which how do does did me tell about please'.split(' '));
/** Bing's feed sometimes answers with unrelated pages: keep only results that share the question's words. */
async function bingFeed(query: string): Promise<Hit[]> {
  const words = query.toLowerCase().split(/\W+/).filter((w) => w.length > 2 && !STOP.has(w));
  const hits = rss(await (await get(`https://www.bing.com/search?format=rss&setlang=en&cc=US&q=${encodeURIComponent(query)}`)).text());
  return hits.filter((h) => {
    const text = `${h.title} ${h.snippet}`.toLowerCase();
    return words.filter((w) => text.includes(w)).length >= Math.min(2, words.length);
  });
}

/** Search the internet and keep it short: a small local model reads only about a page of text. */
export async function webSearch(query: string, count = 4) {
  if (/\b(weather|forecast|temperature|mausam)\b|موسم/i.test(query)) return weather(query);
  const isNews = /\b(news|headlines?|latest|khabar|khabrein)\b|خبر/i.test(query);
  const once = async () => (await Promise.all((isNews ? [news(query)] : [bingFeed(query), wiki(query)]).map((p) => p.catch(() => [] as Hit[])))).flat();
  let hits = await once();
  if (!hits.length) hits = await once(); // a slow moment on the line: try once more
  if (!hits.length) throw new Error('The search found nothing useful. Is the internet connected?');
  return { results: hits.slice(0, count).map((h) => ({ title: h.title.slice(0, 110), text: h.snippet.slice(0, 240), site: h.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0] })) };
}

export const webTools: ToolDef[] = [
  {
    name: 'web_search',
    description: 'Search the internet. Returns the top results with a short text from each. Use it for news, prices, weather, sports, and anything recent or that you do not know.',
    parameters: obj({ query: { type: 'string' }, count: { type: 'integer', default: 4, maximum: 8 } }, ['query']),
    timeoutMs: 20000,
    async run({ query, count }) {
      return { query, ...(await webSearch(String(query), count ?? 4)) };
    },
  },
  {
    name: 'web_fetch',
    description:
      'Fetch a web page or JSON API and return its readable text. For general questions prefer your built-in Google Search; use this to read a specific URL.',
    parameters: obj({ url: { type: 'string' }, max_chars: { type: 'integer', default: 8000, maximum: 40000 } }, ['url']),
    timeoutMs: 20000,
    async run({ url, max_chars }) {
      const u = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      const res = await fetch(u, {
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36' },
        signal: AbortSignal.timeout(15000),
        redirect: 'follow',
      });
      const type = res.headers.get('content-type') ?? '';
      const body = await res.text();
      if (type.includes('json')) return { status: res.status, url: res.url, json: body.slice(0, max_chars) };
      const { title, text } = type.includes('html') ? htmlToText(body) : { title: '', text: body };
      return { status: res.status, url: res.url, title, truncated: text.length > max_chars, text: text.slice(0, max_chars) };
    },
  },
];
