/**
 * Who is in control right now. The user always wins: moving the mouse while JARVIS is using it
 * hands control back at once, and Escape twice (or the STOP button) ends the whole task.
 * Either way every pending action is dropped until the user gives a new instruction.
 */
export type Block = '' | 'takeover' | 'stop';

/** Tools that drive the real mouse or keyboard. */
export const INPUT_TOOLS = new Set([
  'mouse_move', 'mouse_click', 'mouse_drag', 'mouse_scroll', 'type_text', 'press_keys',
  'click_element', 'set_element_text', 'locate_on_screen', 'click_text', 'type_into', 'click_number', 'type_number',
]);

const IN_FLIGHT_PX = 25; // drift during a glide that can only come from the user's hand
const WATCH_PX = 45; // drift shortly after an action (ignores a nudged desk or touchpad jitter)
const WATCH_MS = 4000;
const DOUBLE_ESC_MS = 600;

const MESSAGE: Record<Exclude<Block, ''>, string> = {
  takeover: 'The user moved the mouse and took control. Stop controlling the PC, do not retry, and wait for their next instruction.',
  stop: 'The user pressed STOP. End this task now, do not call more tools, and wait for their next instruction.',
};

class Guard {
  private blocked: Block = '';
  private expected: { x: number; y: number } | null = null;
  private lastAgentAt = 0;
  private lastKeyAt = 0;
  private escWasDown = false;
  private lastEsc = 0;
  private waiters = new Set<(e: Error, kind: Block) => void>();
  onChange: (b: Exclude<Block, ''>) => void = () => {};

  get state() {
    return this.blocked;
  }

  /** A new instruction from the user: JARVIS may act again. */
  begin() {
    this.blocked = '';
    this.expected = null;
  }

  block(kind: Exclude<Block, ''>) {
    if (this.blocked === kind || this.blocked === 'stop') return;
    this.blocked = kind;
    this.expected = null;
    const err = new Error(MESSAGE[kind]);
    for (const w of [...this.waiters]) w(err, kind);
    this.onChange(kind);
  }

  check(input = true) {
    if (this.blocked === 'stop' || (this.blocked === 'takeover' && input)) throw new Error(MESSAGE[this.blocked]);
  }

  /** Rejects as soon as the user stops (or, for input tools, takes over). */
  watch(input: boolean): { promise: Promise<never>; done: () => void } {
    let fn: (e: Error, kind: Block) => void;
    const promise = new Promise<never>((_, rej) => {
      fn = (e, kind) => (kind === 'stop' || input) && rej(e);
      this.waiters.add(fn);
    });
    promise.catch(() => {});
    return { promise, done: () => this.waiters.delete(fn) };
  }

  async sleep(ms: number) {
    const w = this.watch(true);
    let t: NodeJS.Timeout | undefined;
    try {
      await Promise.race([new Promise((r) => (t = setTimeout(r, ms))), w.promise]);
    } finally {
      clearTimeout(t);
      w.done();
    }
  }

  /** Where the agent just put the cursor (read back, so screen-edge clamping is accounted for). */
  moved(at: { x: number; y: number }) {
    this.expected = at;
    this.lastAgentAt = Date.now();
  }

  /** Called before each glide step: has a human hand moved the mouse since the last step? */
  checkGlide(now: { x: number; y: number }) {
    this.check();
    if (this.expected && Math.hypot(now.x - this.expected.x, now.y - this.expected.y) > IN_FLIGHT_PX) {
      this.block('takeover');
      this.check();
    }
  }

  /** The agent pressed a key itself, so an Escape seen right after isn't the user's. */
  keyed() {
    this.lastKeyAt = Date.now();
  }

  /** ~60 Hz: real cursor position and Escape key state. */
  poll(cursor: { x: number; y: number } | null, escDown: boolean) {
    const now = Date.now();
    if (cursor && this.expected && now - this.lastAgentAt < WATCH_MS) {
      if (Math.hypot(cursor.x - this.expected.x, cursor.y - this.expected.y) > WATCH_PX) this.block('takeover');
    } else if (this.expected) this.expected = null;
    if (escDown && !this.escWasDown && now - this.lastKeyAt > 200) {
      if (now - this.lastEsc < DOUBLE_ESC_MS) {
        this.lastEsc = 0;
        this.block('stop');
      } else this.lastEsc = now;
    }
    this.escWasDown = escDown;
  }
}

export const guard = new Guard();