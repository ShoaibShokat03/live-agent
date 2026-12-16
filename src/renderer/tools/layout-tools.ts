/** HUD layout + task checklist tools: arrange panels, move HUD widgets, show live task progress. */
import type { JSONSchema } from '../../shared/types';
import { h } from '../bridge';
import { icon, type IconName } from '../hud/icons';
import { hasPanel, listPanels, movePanel, openPanel } from '../hud/panels';
import { toast } from '../hud/overlays';
import type { UiTool } from './ui-tools';

const obj = (properties: Record<string, JSONSchema>, required: string[] = []): JSONSchema => ({ type: 'object', properties, required });

// ---------------- Task checklist ----------------
type Status = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
const task = { title: '', steps: [] as { text: string; status: Status; note?: string }[], render: () => {} };
const STATUS_ICON: Record<Status, IconName> = { pending: 'minus', running: 'activity', done: 'success', failed: 'error', skipped: 'chevron' };

function mountChecklist(body: HTMLElement) {
  const list = h('ol', { class: 'task-list' });
  body.append(list);
  task.render = () => {
    list.innerHTML = '';
    task.steps.forEach((s) => {
      const li = h('li', { class: `task-step ${s.status}` });
      li.innerHTML = `${icon(STATUS_ICON[s.status], 15)}<span></span>`;
      li.querySelector('span')!.textContent = s.text + (s.note ? ` — ${s.note}` : '');
      list.append(li);
    });
    const done = task.steps.filter((s) => s.status === 'done').length;
    const bar = body.querySelector<HTMLElement>('.task-bar i');
    if (bar) bar.style.width = `${(done / Math.max(1, task.steps.length)) * 100}%`;
  };
  body.prepend(h('div', { class: 'bar task-bar' }, h('i')));
  task.render();
  return () => (task.render = () => {});
}

// ---------------- HUD widget positions ----------------
const POSITIONS = ['top-left', 'top', 'top-right', 'left', 'right', 'bottom-left', 'bottom', 'bottom-right', 'center', 'reset'];
const WIDGETS: Record<string, string> = { log: '#log', topbar: '#core', core: '#core', stats: '#log' };

function place(el: HTMLElement, pos: string) {
  const s = el.style;
  s.left = s.right = s.top = s.bottom = s.transform = '';
  if (pos === 'reset') return;
  const m = 16;
  if (pos.includes('top')) s.top = `${m}px`;
  if (pos.includes('bottom')) s.bottom = `${m + 34}px`; // above the taskbar
  if (pos.includes('left')) s.left = `${m}px`;
  if (pos.includes('right')) s.right = `${m}px`;
  if (pos === 'top' || pos === 'bottom') {
    s.left = '50%';
    s.transform = 'translateX(-50%)';
  }
  if (pos === 'left' || pos === 'right') {
    s.top = '50%';
    s.transform = 'translateY(-50%)';
  }
  if (pos === 'center') {
    s.left = '50%';
    s.top = '50%';
    s.transform = 'translate(-50%, -50%)';
  }
  if (!s.top && !s.bottom && (pos === 'left' || pos === 'right')) s.top = '50%';
}

export function restoreHudLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem('hud-layout') ?? '{}') as Record<string, string>;
    for (const [w, pos] of Object.entries(saved)) {
      const el = document.querySelector<HTMLElement>(WIDGETS[w]);
      if (el) place(el, pos);
    }
  } catch {}
}

function saveHudLayout(widget: string, pos: string) {
  try {
    const saved = JSON.parse(localStorage.getItem('hud-layout') ?? '{}');
    if (pos === 'reset') delete saved[widget];
    else saved[widget] = pos;
    localStorage.setItem('hud-layout', JSON.stringify(saved));
  } catch {}
}

export function layoutTools(): UiTool[] {
  const t = (def: Omit<UiTool, 'location'>): UiTool => ({ ...def, location: 'renderer' });
  return [
    t({
      name: 'task_plan',
      description: 'Start a multi-step task: shows a live checklist of the steps on the HUD. Then work through them and call task_update.',
      parameters: obj({ title: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } } }, ['title', 'steps']),
      run({ title, steps }) {
        task.title = title;
        task.steps = (steps as string[]).map((text) => ({ text, status: 'pending' as Status }));
        if (task.steps[0]) task.steps[0].status = 'running';
        if (hasPanel('task')) task.render();
        else openPanel({ id: 'task', kind: 'custom', title: `TASK · ${title}`, mount: mountChecklist, width: 300 });
        return { steps: task.steps.length };
      },
    }),
    t({
      name: 'task_update',
      description: 'Update a step of the current task checklist (step numbers start at 1). Marking a step done automatically starts the next one.',
      parameters: obj(
        {
          step: { type: 'integer', minimum: 1 },
          status: { type: 'string', enum: ['running', 'done', 'failed', 'skipped'] },
          note: { type: 'string', description: 'Short result or reason' },
        },
        ['step', 'status'],
      ),
      run({ step, status, note }) {
        const s = task.steps[step - 1];
        if (!s) throw new Error(`No step ${step}; the task has ${task.steps.length}`);
        s.status = status;
        s.note = note;
        const next = task.steps[step];
        if (status === 'done' && next?.status === 'pending') next.status = 'running';
        task.render();
        const finished = task.steps.every((x) => x.status === 'done' || x.status === 'skipped');
        if (finished) toast('Task complete', task.title, 'success', 6);
        return { step, status, finished };
      },
    }),
    t({
      name: 'arrange_panels',
      description: 'Lay out all open HUD panels: grid, left (column on the left), right (column on the right), cascade, or focus (one panel large, others to the side).',
      parameters: obj({ layout: { type: 'string', enum: ['grid', 'left', 'right', 'cascade', 'focus'] }, focus_id: { type: 'string' } }, ['layout']),
      run({ layout, focus_id }) {
        const ps = listPanels();
        if (!ps.length) return { arranged: 0 };
        const top = 70, bottom = 720; // keep clear of the top bar and the core orb
        const n = ps.length;
        if (layout === 'grid') {
          const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
          const w = 970 / cols, hh = (bottom - top) / rows;
          ps.forEach((p, i) => movePanel(p.id, { x: 15 + (i % cols) * w, y: top + Math.floor(i / cols) * hh, width: w - 10, height: hh - 12 }));
        } else if (layout === 'left' || layout === 'right') {
          const hh = (bottom - top) / n;
          ps.forEach((p, i) => movePanel(p.id, { x: layout === 'left' ? 12 : 688, y: top + i * hh, width: 300, height: hh - 10 }));
        } else if (layout === 'cascade') {
          ps.forEach((p, i) => movePanel(p.id, { x: 40 + i * 28, y: top + 10 + i * 34, width: 380, height: 420 }));
        } else {
          const main = ps.find((p) => p.id === focus_id) ?? ps[0];
          movePanel(main.id, { x: 170, y: top + 10, width: 560, height: bottom - top - 20 });
          const rest = ps.filter((p) => p !== main);
          rest.forEach((p, i) => movePanel(p.id, { x: 745, y: top + i * ((bottom - top) / Math.max(1, rest.length)), width: 240, height: (bottom - top) / Math.max(1, rest.length) - 10 }));
        }
        return { arranged: n, layout };
      },
    }),
    t({
      name: 'move_hud',
      description: 'Move a fixed HUD widget anywhere on screen: log (system log / stats feed), topbar (status bar), or core (the orb + dock). Remembered across restarts.',
      parameters: obj(
        { element: { type: 'string', enum: ['log', 'topbar', 'core', 'stats'] }, position: { type: 'string', enum: POSITIONS } },
        ['element', 'position'],
      ),
      run({ element, position }) {
        const el = document.querySelector<HTMLElement>(WIDGETS[element]);
        if (!el) throw new Error(`No HUD element ${element}`);
        place(el, position);
        saveHudLayout(element, position);
        return { moved: element, to: position };
      },
    }),
  ];
}
