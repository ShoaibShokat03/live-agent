import type { BrowserWindow } from 'electron';
import { validateArgs } from '../../shared/schema';
import { guard, INPUT_TOOLS } from '../guard';
import { settle, snapshot } from '../settle';
import { log } from '../logger';
import type { JSONSchema, ToolImage, ToolManifest, ToolResult } from '../../shared/types';

export interface ToolContext {
  win: () => BrowserWindow | null;
  /** Push an event to the HUD renderer. */
  emit: (channel: string, payload: unknown) => void;
  /**
   * Run an agent mouse action with the HUD fully click-through, so a JARVIS panel that
   * happens to cover the target can never swallow the AI's click.
   */
  passthrough: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Ask the user to approve something on the HUD (no answer = no). */
  ask: (title: string, detail: string) => Promise<boolean>;
}

export interface ToolDef<A = any> {
  name: string;
  description: string;
  parameters: JSONSchema;
  confirm?: boolean;
  timeoutMs?: number;
  run: (args: A, ctx: ToolContext) => unknown | Promise<unknown>;
}

/** After these, the model is told whether the screen changed, so it needn't look again to check. */
const REPORTS_CHANGE = new Set(['mouse_click', 'press_keys', 'type_text', 'click_element', 'locate_on_screen', 'click_text', 'type_into']);

/** Set by on-screen.ts: wait for a window that is still opening, and keep the list of buttons ready. */
export const hooks: { before: (name: string, args: any) => Promise<void>; after: (name: string) => void } = { before: async () => {}, after: () => {} };

const tools = new Map<string, ToolDef>();

export const obj = (properties: Record<string, JSONSchema>, required: string[] = []): JSONSchema => ({
  type: 'object',
  properties,
  required,
});

export function register(defs: ToolDef[]) {
  for (const d of defs) {
    if (tools.has(d.name)) throw new Error(`Duplicate tool: ${d.name}`);
    tools.set(d.name, d);
  }
}

/** Remove all tools whose name starts with prefix (e.g. connectors being reloaded). */
export function unregisterPrefix(prefix: string) {
  for (const name of [...tools.keys()]) if (name.startsWith(prefix)) tools.delete(name);
}

export function manifest(): ToolManifest[] {
  return [...tools.values()].map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    confirm: t.confirm,
    timeoutMs: t.timeoutMs,
    location: 'main',
  }));
}

/**
 * Single entry point for every main-process tool: validate → run with timeout → normalize.
 * A tool may return `{ __image: {data, mimeType}, ...rest }` to hand an image to the model.
 */
export async function execute(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  const def = tools.get(name);
  if (!def) return { ok: false, error: `Unknown tool "${name}"`, ms: 0 };

  const v = validateArgs(def.parameters, rawArgs ?? {});
  if (!v.ok) return { ok: false, error: `Invalid arguments: ${v.errors.join('; ')}`, ms: ms() };

  const input = INPUT_TOOLS.has(name);
  const limit = def.timeoutMs ?? 20000;
  const stop = guard.watch(input);
  let timer: NodeJS.Timeout | undefined;
  let entered = false;
  try {
    guard.check(input);
    await hooks.before(name, v.value);
    entered = true;
    guard.check(input);
    const before = REPORTS_CHANGE.has(name) ? snapshot() : null;
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`Timed out after ${limit}ms`)), limit);
    });
    let out: any = await Promise.race([Promise.resolve(def.run(v.value, ctx)), timeout, stop.promise]);
    let image: ToolImage | undefined;
    if (out && typeof out === 'object' && '__image' in out) {
      const { __image, ...rest } = out;
      image = __image;
      out = rest;
    }
    if (before && out && typeof out === 'object') out = { ...out, screen: await settle(before) };
    return { ok: true, result: out ?? 'done', image, ms: ms() };
  } catch (e: any) {
    if (!guard.state) log('error', `tool:${name}`, e?.message ?? String(e), { args: name === 'remember' ? '(private)' : v.value, stack: e?.stack?.split('\n').slice(0, 4).join(' | ') });
    return { ok: false, error: e?.message ?? String(e), ms: ms() };
  } finally {
    clearTimeout(timer);
    stop.done();
    if (entered) hooks.after(name);
  }
}
