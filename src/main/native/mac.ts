/**
 * macOS native layer — the counterpart of win32.ts / uia.ts.
 *  - Mouse & keyboard: CoreGraphics events via koffi (CGEventPost), coordinates in points.
 *  - Windows, popups, UI elements: Accessibility API through System Events (JXA / osascript).
 * Needs macOS permissions: Accessibility (control), Screen Recording (vision), Automation
 * (System Events / browsers). JARVIS asks for them on first launch.
 */
import { execFile } from 'node:child_process';
import koffi from 'koffi';

export const isMac = process.platform === 'darwin';

// ---------------- osascript ----------------
export function osa(script: string, lang: 'AppleScript' | 'JavaScript' = 'AppleScript', timeout = 20000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile('osascript', ['-l', lang, '-e', script], { timeout, maxBuffer: 16 << 20 }, (e, out, err) =>
      e ? reject(new Error((err || e.message).toString().trim().replace(/^.*execution error: /, ''))) : resolve(out.trim()),
    ),
  );
}
/** Run JXA that ends with an expression; returns its JSON-parsed value. */
export async function jxa<T = any>(body: string, timeout = 20000): Promise<T> {
  const out = await osa(`(() => { ${body} })()`, 'JavaScript', timeout);
  return out ? JSON.parse(out) : (undefined as T);
}
export const asStr = (s: string) => JSON.stringify(s); // safe JS string literal for JXA

// ---------------- CoreGraphics input ----------------
let cg: ReturnType<typeof bindCG> | null = null;
function bindCG() {
  const lib = koffi.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices');
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  koffi.struct('CGPoint', { x: 'double', y: 'double' });
  return {
    CGEventCreate: lib.func('void* CGEventCreate(void* source)'),
    CGEventGetLocation: lib.func('CGPoint CGEventGetLocation(void* event)'),
    CGWarpMouseCursorPosition: lib.func('int32_t CGWarpMouseCursorPosition(CGPoint p)'),
    CGEventCreateMouseEvent: lib.func('void* CGEventCreateMouseEvent(void* source, uint32_t type, CGPoint p, uint32_t button)'),
    CGEventCreateKeyboardEvent: lib.func('void* CGEventCreateKeyboardEvent(void* source, uint16_t key, bool down)'),
    CGEventCreateScrollWheelEvent: lib.func('void* CGEventCreateScrollWheelEvent(void* source, uint32_t units, uint32_t count, int32_t w1, ...)'),
    CGEventSetFlags: lib.func('void CGEventSetFlags(void* event, uint64_t flags)'),
    CGEventSetIntegerValueField: lib.func('void CGEventSetIntegerValueField(void* event, uint32_t field, int64_t value)'),
    CGEventPost: lib.func('void CGEventPost(uint32_t tap, void* event)'),
    CFRelease: cf.func('void CFRelease(void* obj)'),
  };
}
const g = () => (cg ??= bindCG());
const post = (ev: unknown) => {
  g().CGEventPost(0, ev); // kCGHIDEventTap
  g().CFRelease(ev);
};

const MOUSE = { left: [1, 2, 0], right: [3, 4, 1], middle: [25, 26, 2] } as const; // [down, up, button]
const DRAG = { left: 6, right: 7, middle: 27 } as const;
let held: keyof typeof MOUSE | null = null;

export function cursorPos() {
  const e = g().CGEventCreate(null);
  const p = g().CGEventGetLocation(e);
  g().CFRelease(e);
  return { x: p.x, y: p.y };
}
export function setCursor(x: number, y: number) {
  const p = { x, y };
  // While a button is held, a "dragged" event moves the cursor and the dragged item together.
  if (held) post(g().CGEventCreateMouseEvent(null, DRAG[held], p, MOUSE[held][2]));
  else {
    g().CGWarpMouseCursorPosition(p);
    post(g().CGEventCreateMouseEvent(null, 5, p, 0)); // kCGEventMouseMoved: hover effects update
  }
}
export function mouseDown(b: keyof typeof MOUSE = 'left', clickState = 1) {
  const ev = g().CGEventCreateMouseEvent(null, MOUSE[b][0], cursorPos(), MOUSE[b][2]);
  g().CGEventSetIntegerValueField(ev, 1, clickState); // kCGMouseEventClickState (double-click = 2)
  post(ev);
  held = b;
}
export function mouseUp(b: keyof typeof MOUSE = 'left', clickState = 1) {
  const ev = g().CGEventCreateMouseEvent(null, MOUSE[b][1], cursorPos(), MOUSE[b][2]);
  g().CGEventSetIntegerValueField(ev, 1, clickState);
  post(ev);
  held = null;
}
export function wheel(notches: number, horizontal = false) {
  // units=1 (line); vertical: positive = up (same convention as Windows wheel delta)
  const lines = Math.round(notches * 3);
  // Variadic C call: wheel1 (vertical) is a fixed argument; wheel2 (horizontal) is typed explicitly.
  post(horizontal ? g().CGEventCreateScrollWheelEvent(null, 1, 2, 0, 'int32_t', lines) : g().CGEventCreateScrollWheelEvent(null, 1, 1, lines));
}

// ---------------- Keyboard ----------------
/** macOS virtual key codes (ANSI layout). */
export const KEYCODE: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '=': 24, '9': 25, '7': 26, '-': 27, '8': 28, '0': 29,
  ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35, enter: 36, return: 36, l: 37, j: 38, "'": 39, k: 40, ';': 41,
  '\\': 42, ',': 43, '/': 44, n: 45, m: 46, '.': 47, tab: 48, space: 49, '`': 50, backspace: 51, esc: 53, escape: 53,
  capslock: 57, f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103,
  f12: 111, home: 115, pageup: 116, delete: 117, del: 117, end: 119, pagedown: 121, left: 123, right: 124, down: 125, up: 126,
};
/** Modifier names → CGEventFlags. "win"/"meta"/"cmd" = ⌘ Command. */
export const MODS: Record<string, number> = {
  shift: 0x20000, ctrl: 0x40000, control: 0x40000, alt: 0x80000, option: 0x80000, opt: 0x80000,
  cmd: 0x100000, command: 0x100000, meta: 0x100000, win: 0x100000, windows: 0x100000, fn: 0x800000,
};

export function validKey(k: string) {
  const key = k.trim().toLowerCase();
  if (!(key in KEYCODE) && !(key in MODS)) throw new Error(`Unknown key "${k}"`);
}

/** Press a chord like "cmd+c", "cmd+shift+4", "ctrl+alt+right". */
export function chord(combo: string) {
  const parts = combo.split('+').map((k) => k.trim().toLowerCase()).filter(Boolean);
  const last = parts.pop();
  if (!last) return;
  let flags = 0;
  for (const p of parts) {
    if (!(p in MODS)) throw new Error(`Unknown modifier "${p}"`);
    flags |= MODS[p];
  }
  if (!(last in KEYCODE)) {
    if (last in MODS) return; // a lone modifier press does nothing useful on macOS
    throw new Error(`Unknown key "${last}"`);
  }
  const key = KEYCODE[last];
  for (const down of [true, false]) {
    const ev = g().CGEventCreateKeyboardEvent(null, key, down);
    g().CGEventSetFlags(ev, flags);
    post(ev);
  }
}

// ---------------- Windows (System Events) ----------------
export interface MacWin {
  id: number; // pid * 1000 + window index (1-based)
  pid: number;
  index: number;
  app: string;
  title: string;
  rect: { x: number; y: number; w: number; h: number };
  minimized: boolean;
  focused: boolean;
  dialog: boolean;
}

export async function listMacWindows(): Promise<MacWin[]> {
  return jxa<MacWin[]>(`
    const se = Application('System Events');
    const out = [];
    const procs = se.processes.whose({ backgroundOnly: false })();
    for (const p of procs) {
      let wins; try { wins = p.windows(); } catch (e) { continue; }
      const pid = p.unixId(), app = p.name(), front = p.frontmost();
      wins.forEach((w, i) => {
        try {
          const pos = w.position(), size = w.size();
          let min = false, sub = '';
          try { min = w.attributes.byName('AXMinimized').value(); } catch (e) {}
          try { sub = w.subrole(); } catch (e) {}
          out.push({ id: pid * 1000 + i + 1, pid, index: i + 1, app, title: w.name() || '', rect: { x: pos[0], y: pos[1], w: size[0], h: size[1] },
            minimized: !!min, focused: front && i === 0, dialog: /Dialog|SystemDialog|Sheet/.test(sub || '') });
        } catch (e) {}
      });
    }
    return JSON.stringify(out);`, 30000);
}

const winRef = (id: number) => {
  const pid = Math.floor(id / 1000), idx = id % 1000;
  return `const se = Application('System Events'); const p = se.processes.whose({ unixId: ${pid} })[0]; const w = p.windows[${idx - 1}];`;
};

export async function macWindowAction(
  id: number,
  action: 'focus' | 'minimize' | 'restore' | 'maximize' | 'close' | 'fullscreen' | 'move',
  box?: { x: number; y: number; w: number; h: number },
) {
  const js: Record<string, string> = {
    focus: `p.frontmost = true; try { w.actions.byName('AXRaise').perform(); } catch (e) {}`,
    minimize: `w.attributes.byName('AXMinimized').value = true;`,
    restore: `w.attributes.byName('AXMinimized').value = false; p.frontmost = true;`,
    close: `const b = w.buttons.whose({ subrole: 'AXCloseButton' })[0]; b.click();`,
    fullscreen: `w.attributes.byName('AXFullScreen').value = true;`,
    maximize: `w.attributes.byName('AXMinimized').value = false; w.position = [${box?.x ?? 0}, ${box?.y ?? 0}]; w.size = [${box?.w ?? 1440}, ${box?.h ?? 900}];`,
    move: `w.attributes.byName('AXMinimized').value = false; w.position = [${Math.round(box?.x ?? 0)}, ${Math.round(box?.y ?? 0)}]; w.size = [${Math.round(box?.w ?? 800)}, ${Math.round(box?.h ?? 600)}];`,
  };
  await jxa(`${winRef(id)} ${js[action]} return '"ok"';`);
}

export async function focusMacWindow(id: number) {
  await macWindowAction(id, 'focus');
}

// ---------------- UI elements (Accessibility tree) ----------------
export interface MacElement { i: number; t: string; n: string; x: number; y: number; w: number; h: number; en: boolean; f: boolean; v?: string; s?: boolean }

const ROLE: Record<string, string> = {
  AXButton: 'Button', AXTextField: 'Edit', AXTextArea: 'Edit', AXSearchField: 'Edit', AXSecureTextField: 'Edit', AXComboBox: 'ComboBox',
  AXCheckBox: 'CheckBox', AXRadioButton: 'RadioButton', AXPopUpButton: 'ComboBox', AXMenuButton: 'SplitButton', AXLink: 'Hyperlink',
  AXTab: 'TabItem', AXRadioGroup: 'TabItem', AXMenuItem: 'MenuItem', AXMenuBarItem: 'MenuItem', AXRow: 'ListItem', AXCell: 'DataItem',
  AXSlider: 'Slider', AXIncrementor: 'Spinner', AXStaticText: 'Text', AXImage: 'Image', AXDisclosureTriangle: 'TreeItem',
};

/** Interactive elements of a window (front window of the frontmost app by default). */
export async function scanMacWindow(id: number | null, max = 300, text = false): Promise<MacElement[]> {
  const target = id
    ? winRef(id)
    : `const se = Application('System Events'); const p = se.processes.whose({ frontmost: true })[0]; const w = p.windows[0];`;
  const roles = Object.keys(ROLE).filter((r) => text || (r !== 'AXStaticText' && r !== 'AXImage'));
  const raw = await jxa<any[]>(`${target}
    const want = ${JSON.stringify(roles)};
    const out = [];
    const all = w.entireContents();
    for (const e of all) {
      if (out.length >= ${max}) break;
      try {
        const role = e.role(); if (want.indexOf(role) < 0) continue;
        const pos = e.position(), size = e.size(); if (!size || size[0] < 3 || size[1] < 3) continue;
        let name = ''; try { name = e.name() || e.description() || e.title() || ''; } catch (x) {}
        let val; try { const v = e.value(); if (typeof v === 'string' || typeof v === 'number') val = String(v); } catch (x) {}
        let en = true; try { en = e.enabled(); } catch (x) {}
        let foc = false; try { foc = e.focused(); } catch (x) {}
        let sel; try { sel = e.selected(); } catch (x) {}
        out.push({ role, name: String(name).slice(0, 80), x: pos[0], y: pos[1], w: size[0], h: size[1], en, f: foc, v: val, s: sel });
      } catch (x) {}
    }
    return JSON.stringify(out);`, 45000);
  return raw.map((e, i) => ({ i, t: ROLE[e.role] ?? e.role, n: e.name, x: e.x, y: e.y, w: e.w, h: e.h, en: e.en, f: e.f, v: e.v ? String(e.v).slice(0, 300) : undefined, s: e.s || undefined }));
}

// ---------------- Permissions ----------------
export function settingsPane(pane: 'accessibility' | 'screen' | 'automation' | 'microphone' | 'camera') {
  const map = { accessibility: 'Privacy_Accessibility', screen: 'Privacy_ScreenCapture', automation: 'Privacy_Automation', microphone: 'Privacy_Microphone', camera: 'Privacy_Camera' };
  return `x-apple.systempreferences:com.apple.preference.security?${map[pane]}`;
}
