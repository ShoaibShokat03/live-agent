import type { FunctionCall, FunctionResponse } from '@google/genai';
import { validateArgs } from '../../shared/schema';
import type { ToolManifest, ToolResult } from '../../shared/types';
import { hud } from '../bridge';
import { confirmAction, logEnd, logStart } from '../hud/overlays';
import type { UiTool } from './ui-tools';

/** These share the mouse, keyboard or one app's state, so calls sent together run in the given order. */
const IN_ORDER =
  /^(mouse_|web_|type_|press_keys|click_|set_element_text|locate_on_screen|scan_ui|read_screen|look_at_screen|open_app|open_url|window_control|arrange_windows|handle_popup|browser_control|wait|guide_user|write_file|(copy|move|delete)_path|create_folder|run_command)/;

const MAX_RESULT_CHARS = 12000;

/** Keep tool outputs small: the model pays for every token and latency grows with size. */
function compact(value: unknown): unknown {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  if (s === undefined) return 'done';
  if (s.length <= MAX_RESULT_CHARS) return value;
  return `${s.slice(0, MAX_RESULT_CHARS)}… [truncated ${s.length - MAX_RESULT_CHARS} chars]`;
}

export interface DispatcherHooks {
  autoApprove: () => boolean;
  sendImage: (b64: string, mimeType: string) => void;
  /** Runs after each tool that acts on the screen. */
  onActed?: () => void;
  onBusy: (busy: boolean) => void;
}

/** Only looks something up or locks the screen: nothing to ask permission for. One plain command, no joining, no variables, no file contents. */
export function harmless(name: string, args: Record<string, unknown>): boolean {
  if (name === 'system_power') return args.action === 'lock' || args.action === 'cancel';
  if (name !== 'run_command') return false;
  const c = String(args.command ?? '').trim();
  return /^(Get-(Date|Process|Service|ComputerInfo|Volume|Disk|NetAdapter|NetIPAddress|HotFix|Printer|TimeZone|Uptime)( -\w+)*|hostname|whoami|ipconfig|systeminfo|tasklist|ver)$/i.test(c);
}

/** The question in plain words, and the exact details under it. */
export function question(name: string, args: Record<string, unknown>): [string, string] {
  const all = JSON.stringify(args, null, 2).slice(0, 1500);
  switch (name) {
    case 'run_command': return ['Run this command on your PC?', String(args.command ?? '')];
    case 'delete_path': return ['Move this to the Recycle Bin?', String(args.path ?? '')];
    case 'write_file': return ['Save this file?', `${args.path}\n\n${String(args.content ?? '').slice(0, 1200)}`];
    case 'system_power': return [`${{ restart: 'Restart', shutdown: 'Shut down', sleep: 'Put to sleep', hibernate: 'Hibernate', sign_out: 'Sign out of' }[String(args.action)] ?? args.action} this PC?`, ''];
    default: return [`Allow "${name.replace(/_/g, ' ')}"?`, all];
  }
}

/**
 * Unified tool router. Every call — main-process (OS) or renderer (HUD) — goes through
 * the same pipeline: lookup → validate → confirm (if dangerous) → execute → log → respond.
 * Calls in one batch run in parallel, except screen and file actions, which run in order.
 */
export class Dispatcher {
  private specs = new Map<string, ToolManifest>();
  private ui = new Map<string, UiTool>();
  private cancelled = new Set<string>();
  private inflight = 0;

  constructor(mainTools: ToolManifest[], uiTools: UiTool[], private hooks: DispatcherHooks) {
    for (const t of mainTools) this.specs.set(t.name, t);
    for (const t of uiTools) {
      this.specs.set(t.name, t);
      this.ui.set(t.name, t);
    }
  }

  get manifests(): ToolManifest[] {
    return [...this.specs.values()].map(({ name, description, parameters, confirm, timeoutMs, location }) => ({
      name, description, parameters, confirm, timeoutMs, location,
    }));
  }

  cancel(ids: string[]) {
    ids.forEach((id) => this.cancelled.add(id));
  }

  async handle(calls: FunctionCall[]): Promise<FunctionResponse[]> {
    this.inflight += calls.length;
    this.hooks.onBusy(true);
    try {
      let queue: Promise<unknown> = Promise.resolve();
      let broken = '';
      const responses = await Promise.all(
        calls.map((c) => {
          if (!IN_ORDER.test(c.name ?? '')) return this.runOne(c);
          const p = queue.then(async () => {
            // Later steps were planned for a screen that never appeared, so don't click blindly.
            if (broken) return { id: c.id, name: c.name, response: { error: `Skipped: the earlier step ${broken} failed. Check the screen and plan again.` } };
            const r = await this.runOne(c);
            if ((r.response as any)?.error) broken = c.name ?? '';
            this.hooks.onActed?.();
            return r;
          });
          queue = p;
          return p;
        }),
      );
      return responses.filter((r) => !this.cancelled.has(r.id ?? ''));
    } finally {
      this.inflight -= calls.length;
      if (!this.inflight) this.hooks.onBusy(false);
    }
  }

  private async runOne(call: FunctionCall): Promise<FunctionResponse> {
    const id = call.id ?? crypto.randomUUID();
    const name = call.name ?? '';
    const args = call.args ?? {};
    logStart(id, name, args);
    const res = await this.exec(name, args);
    if (res.image) this.hooks.sendImage(res.image.data, res.image.mimeType);
    logEnd(id, res.ok, res.ms, res.error);
    return {
      id,
      name,
      response: res.ok ? { output: compact(res.result) } : { error: res.error },
    };
  }

  private async exec(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const spec = this.specs.get(name);
    if (!spec) return { ok: false, error: `Unknown tool "${name}"`, ms: 0 };

    if (spec.confirm && !harmless(name, args) && !this.hooks.autoApprove()) {
      const ok = await confirmAction(...question(name, args));
      if (!ok) return { ok: false, error: 'The user denied permission for this action.', ms: 0 };
    }

    if (spec.location === 'main') return hud.execTool(name, args);

    const t0 = performance.now();
    const v = validateArgs(spec.parameters, args);
    if (!v.ok) return { ok: false, error: `Invalid arguments: ${v.errors.join('; ')}`, ms: 0 };
    try {
      const limit = spec.timeoutMs ?? 60000;
      let timer = 0;
      const result = await Promise.race([
        Promise.resolve(this.ui.get(name)!.run(v.value)),
        new Promise((_, rej) => (timer = window.setTimeout(() => rej(new Error(`Timed out after ${limit}ms`)), limit))),
      ]).finally(() => clearTimeout(timer));
      return { ok: true, result: result ?? 'done', ms: Math.round(performance.now() - t0) };
    } catch (e: any) {
      hud.log('error', `tool:${name}`, e?.message ?? String(e), { args: v.value });
      return { ok: false, error: e?.message ?? String(e), ms: Math.round(performance.now() - t0) };
    }
  }
}
