import { answerDialog, byId, closeBrowser, describe, page, pendingDialog, readText, setCurrent, settle, snapshot } from '../browser';
import { obj, type ToolDef } from './registry';

const ID = { type: 'integer', minimum: 1, description: 'Element number from the latest web_snapshot' } as const;

/** After an action: where are we now + what can be done next (compact). */
async function after(note: object, limit = 60) {
  const dlg = pendingDialog();
  if (dlg) return { ...note, dialog: dlg, note: 'A browser dialog is open — answer it with web_dialog.' };
  const p = await page();
  await settle(p, 3000);
  return { ...note, page: describe(await snapshot(), limit) };
}

const normalizeUrl = (u: string) =>
  /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : /\s/.test(u) || !/\./.test(u) ? `https://www.google.com/search?q=${encodeURIComponent(u)}` : `https://${u}`;

export const webAgentTools: ToolDef[] = [
  {
    name: 'web_open',
    description:
      "Open a URL (or search text) in JARVIS's own browser and return the page's numbered interactive elements. " +
      'Use this browser for any web TASK (forms, logins, shopping, booking, research clicks) — it is precise and fast. new_tab keeps the current page.',
    parameters: obj({ url: { type: 'string' }, new_tab: { type: 'boolean', default: false } }, ['url']),
    timeoutMs: 45000,
    async run({ url, new_tab }) {
      let p = await page();
      if (new_tab) {
        p = await p.context().newPage();
      }
      await p.goto(normalizeUrl(url), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await p.bringToFront();
      return after({ opened: p.url() });
    },
  },
  {
    name: 'web_snapshot',
    description:
      'List the numbered interactive elements (links, buttons, inputs with labels and current values, dropdown options, checkboxes) of the current page. ' +
      'Numbers change after the page changes — re-snapshot before acting if unsure.',
    parameters: obj({
      query: { type: 'string', description: 'Only elements whose label/value/link contains this text' },
      limit: { type: 'integer', default: 120, maximum: 400 },
    }),
    async run({ query, limit }) {
      return describe(await snapshot(), limit, query);
    },
  },
  {
    name: 'web_click',
    description: 'Click an element by number (or by its visible text). Auto-scrolls to it and waits for the page to react.',
    parameters: obj({
      id: ID,
      text: { type: 'string', description: 'Alternative: click the element showing this text' },
      double: { type: 'boolean', default: false },
    }),
    timeoutMs: 30000,
    async run({ id, text, double }) {
      const p = await page();
      const loc = id ? await byId(id) : p.getByText(text, { exact: false }).first();
      if (!id && !text) throw new Error('Give an element id or text');
      // A click that opens alert/confirm freezes the page; return as soon as the dialog appears.
      const dialogOpened = new Promise<void>((res) => p.once('dialog', () => res()));
      await Promise.race([double ? loc.dblclick({ timeout: 8000 }) : loc.click({ timeout: 8000 }), dialogOpened]);
      return after({ clicked: id ?? text });
    },
  },
  {
    name: 'web_fill',
    description:
      'Fill a form in one go. Each field: element number + value. Text inputs/textareas get the text; dropdowns get the option label; ' +
      'checkboxes/radios/switches get "true"/"false". Set submit_id to click a submit button afterwards, or press_enter=true.',
    parameters: obj(
      {
        fields: {
          type: 'array',
          items: obj({ id: ID, value: { type: 'string' } }, ['id', 'value']),
        },
        submit_id: { type: 'integer', minimum: 1, description: 'Button to click after filling' },
        press_enter: { type: 'boolean', default: false },
      },
      ['fields'],
    ),
    timeoutMs: 60000,
    async run({ fields, submit_id, press_enter }) {
      const p = await page();
      const done: string[] = [];
      for (const f of fields as { id: number; value: string }[]) {
        const loc = await byId(f.id);
        const info = await loc.evaluate((el: any) => ({ tag: el.tagName.toLowerCase(), type: (el.type || '').toLowerCase(), role: el.getAttribute('role') || '' }));
        const truthy = /^(true|yes|on|1|checked)$/i.test(f.value);
        if (info.tag === 'select') {
          await loc.selectOption({ label: f.value }).catch(() => loc.selectOption(f.value));
        } else if (info.type === 'checkbox' || info.type === 'radio' || /checkbox|radio|switch/.test(info.role)) {
          truthy ? await loc.check({ timeout: 5000 }) : await loc.uncheck({ timeout: 5000 }).catch(() => {});
        } else {
          await loc.fill(f.value, { timeout: 8000 });
        }
        done.push(`[${f.id}]`);
      }
      if (submit_id) await (await byId(submit_id)).click({ timeout: 8000 });
      else if (press_enter) await p.keyboard.press('Enter');
      return after({ filled: done.join(' '), submitted: !!(submit_id || press_enter) });
    },
  },
  {
    name: 'web_type',
    description: 'Type text into the focused element (or element id) key by key — for search boxes with autocomplete, chat inputs, editors.',
    parameters: obj({ text: { type: 'string' }, id: ID, press_enter: { type: 'boolean', default: false } }, ['text']),
    timeoutMs: 30000,
    async run({ text, id, press_enter }) {
      const p = await page();
      if (id) await (await byId(id)).click({ timeout: 8000 });
      await p.keyboard.type(text, { delay: 12 });
      if (press_enter) await p.keyboard.press('Enter');
      return after({ typed: text.length });
    },
  },
  {
    name: 'web_press',
    description: 'Press keys in the browser page, e.g. "Enter", "Escape", "Tab", "Control+A", "ArrowDown".',
    parameters: obj({ keys: { type: 'string' } }, ['keys']),
    async run({ keys }) {
      await (await page()).keyboard.press(keys);
      return after({ pressed: keys }, 30);
    },
  },
  {
    name: 'web_scroll',
    description: 'Scroll the page: down/up by pages, to top/bottom, or bring element id into view.',
    parameters: obj({
      direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'], default: 'down' },
      pages: { type: 'number', default: 1, minimum: 0.2, maximum: 20 },
      id: ID,
    }),
    async run({ direction, pages, id }) {
      const p = await page();
      if (id) await (await byId(id)).scrollIntoViewIfNeeded();
      else
        await p.evaluate(
          ([d, n]) => {
            const h = innerHeight * (n as number) * 0.85;
            if (d === 'top') scrollTo({ top: 0 });
            else if (d === 'bottom') scrollTo({ top: document.documentElement.scrollHeight });
            else scrollBy({ top: d === 'up' ? -h : h });
          },
          [direction, pages] as const,
        );
      await p.waitForTimeout(250);
      return after({ scrolled: id ? `to [${id}]` : direction }, 60);
    },
  },
  {
    name: 'web_read',
    description: 'Read the text content of the current page (main content first) to answer questions, summarize, or extract data.',
    parameters: obj({ selector: { type: 'string', description: 'Optional CSS selector to read only part of the page' }, max_chars: { type: 'integer', default: 8000, maximum: 40000 } }),
    run: ({ selector, max_chars }) => readText(max_chars, selector),
  },
  {
    name: 'web_nav',
    description: 'Browser navigation and tabs of JARVIS\'s browser: back, forward, reload, list_tabs, switch_tab (index), close_tab, close_browser.',
    parameters: obj(
      {
        action: { type: 'string', enum: ['back', 'forward', 'reload', 'list_tabs', 'switch_tab', 'close_tab', 'close_browser'] },
        index: { type: 'integer', minimum: 1, description: 'Tab number for switch_tab / close_tab' },
      },
      ['action'],
    ),
    timeoutMs: 30000,
    async run({ action, index }) {
      if (action === 'close_browser') {
        await closeBrowser();
        return 'closed';
      }
      const p = await page();
      const pages = p.context().pages();
      const pick = () => {
        const t = pages[(index ?? pages.indexOf(p) + 1) - 1];
        if (!t) throw new Error(`No tab ${index}; there are ${pages.length}`);
        return t;
      };
      switch (action) {
        case 'back': await p.goBack({ timeout: 15000 }).catch(() => {}); break;
        case 'forward': await p.goForward({ timeout: 15000 }).catch(() => {}); break;
        case 'reload': await p.reload({ timeout: 20000 }); break;
        case 'list_tabs':
          return { tabs: await Promise.all(pages.map(async (t, i) => ({ index: i + 1, title: await t.title(), url: t.url(), current: t === p }))) };
        case 'switch_tab': {
          const t = pick();
          await t.bringToFront();
          setCurrent(t);
          break;
        }
        case 'close_tab': await pick().close(); break;
      }
      return after({ action });
    },
  },
  {
    name: 'web_dialog',
    description: 'Answer a browser popup dialog (alert / confirm / prompt / "leave site?"): accept or dismiss, optional text for prompts.',
    parameters: obj({ accept: { type: 'boolean', default: true }, text: { type: 'string' } }),
    run: async ({ accept, text }) => answerDialog(accept, text),
  },
  {
    name: 'web_screenshot',
    description: "See the browser page visually (layout, images, charts, captchas). Prefer web_snapshot/web_read for text and actions.",
    parameters: obj({ full_page: { type: 'boolean', default: false } }),
    timeoutMs: 30000,
    async run({ full_page }) {
      const p = await page();
      const buf = await p.screenshot({ type: 'jpeg', quality: 70, fullPage: full_page });
      return { __image: { data: buf.toString('base64'), mimeType: 'image/jpeg' }, url: p.url(), note: 'Browser screenshot sent as a vision frame.' };
    },
  },
  {
    name: 'web_wait',
    description: 'Wait until some text appears on the page (e.g. after submitting), or for a number of seconds.',
    parameters: obj({ text: { type: 'string' }, seconds: { type: 'number', default: 10, maximum: 60 } }),
    timeoutMs: 65000,
    async run({ text, seconds }) {
      const p = await page();
      if (text) await p.getByText(text, { exact: false }).first().waitFor({ timeout: seconds * 1000 });
      else await p.waitForTimeout(seconds * 1000);
      return after({ waited: text ?? `${seconds}s` }, 40);
    },
  },
  {
    name: 'web_run_js',
    description: 'Run JavaScript in the current page and return the result (advanced: extract complex data, operate custom widgets).',
    parameters: obj({ code: { type: 'string', description: 'An expression or function body; use return for a value' } }, ['code']),
    confirm: true,
    async run({ code }) {
      const p = await page();
      const result = await p.evaluate((src) => {
        // eslint-disable-next-line no-new-func
        const fn = new Function(src.includes('return') ? src : `return (${src})`);
        return Promise.resolve(fn()).then((v) => JSON.parse(JSON.stringify(v ?? null)));
      }, code);
      return { result };
    },
  },
];
