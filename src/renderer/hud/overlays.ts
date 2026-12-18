import type { DrawSpec } from '../../shared/types';
import { $, esc, h, nh, nw, nx, ny } from '../bridge';
import { iconEl } from './icons';

// ---------------- Toasts ----------------
export type Level = 'info' | 'success' | 'warning' | 'error';

export function toast(title: string, message = '', level: Level = 'info', seconds = 5) {
  const el = h(
    'div',
    { class: `toast ${level}`, 'data-hit': true },
    h('span', { class: 'toast-icon' }, iconEl(level, 14)),
    h('div', { class: 'toast-text' }, h('b', {}, title), message ? h('p', {}, message) : null),
    h('i', { class: 'toast-bar' }),
  );
  (el.querySelector('.toast-bar') as HTMLElement).style.animationDuration = `${seconds}s`;
  $('#toasts').prepend(el);
  const close = () => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  };
  el.onclick = close;
  setTimeout(close, seconds * 1000);
}

// ---------------- Activity log ----------------
const MAX_LOG = 40;

export function logStart(id: string, name: string, args: unknown) {
  const summary = summarize(args);
  const el = h(
    'div',
    { class: 'log-row run', 'data-call': id },
    h('span', { class: 'log-time' }, new Date().toLocaleTimeString([], { hour12: false })),
    h('span', { class: 'log-name' }, name),
    h('span', { class: 'log-args', title: summary }, summary),
    h('span', { class: 'log-status' }, '…'),
  );
  const list = $('#log-list');
  list.prepend(el);
  while (list.childElementCount > MAX_LOG) list.lastElementChild?.remove();
  $('#log').classList.add('active');
}

export function logEnd(id: string, ok: boolean, ms: number, detail?: string) {
  const el = document.querySelector<HTMLElement>(`[data-call="${CSS.escape(id)}"]`);
  if (!el) return;
  el.classList.remove('run');
  el.classList.add(ok ? 'ok' : 'err');
  el.querySelector('.log-status')!.textContent = ok ? `${ms}ms` : 'failed';
  if (detail) el.title = detail;
  if (!document.querySelector('.log-row.run')) $('#log').classList.remove('active');
}

function summarize(args: unknown) {
  if (!args || typeof args !== 'object') return '';
  return Object.entries(args as Record<string, unknown>)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ')
    .slice(0, 120);
}

// ---------------- Screen FX ----------------
export function rippleAt(x: number, y: number, kind: 'click' | 'move' = 'click') {
  const el = h('div', { class: `fx-ripple ${kind}` });
  el.style.left = `${nx(x)}px`;
  el.style.top = `${ny(y)}px`;
  $('#fx').append(el);
  setTimeout(() => el.remove(), 900);
}

// ---------------- JARVIS's own pointer ----------------
let pointer: HTMLElement | null = null;
let pointerTimer: ReturnType<typeof setTimeout> | undefined;
let pointerAt = { x: 0.5, y: 0.5 };
/** A small pointer of its own that shows where it is about to click and what it is doing. Fades when idle. */
export function agentPointer(x: number | null, y: number | null, label = '', kind: 'aim' | 'click' | 'move' | 'type' = 'move') {
  if (!pointer) {
    pointer = h('div', { class: 'fx-pointer' });
    pointer.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 2.5l15 8.6-6.6 1.6-3 6.3z" /></svg><span></span>';
    $('#fx').append(pointer);
  }
  if (x !== null && y !== null) pointerAt = { x, y };
  pointer.style.transform = `translate(${nx(pointerAt.x)}px, ${ny(pointerAt.y)}px)`;
  const span = pointer.querySelector('span')!;
  span.textContent = label.length > 40 ? label.slice(0, 40) + '…' : label;
  pointer.classList.toggle('labelled', !!label);
  pointer.classList.toggle('pressed', kind === 'click');
  pointer.classList.add('show');
  clearTimeout(pointerTimer);
  pointerTimer = setTimeout(() => pointer?.classList.remove('show', 'pressed'), kind === 'aim' ? 6000 : 3500);
}

export function markRegion(box: { x: number; y: number; width: number; height: number }, label = '', seconds = 6, color?: string) {
  const el = h('div', { class: 'fx-mark' }, label ? h('span', {}, label) : null);
  Object.assign(el.style, {
    left: `${nx(box.x)}px`,
    top: `${ny(box.y)}px`,
    width: `${nw(box.width)}px`,
    height: `${nh(box.height)}px`,
  });
  if (color) el.style.setProperty('--accent', color);
  $('#fx').append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 400);
  }, seconds * 1000);
}

/** Teaching overlay: a hand-drawn style circle, arrow, box or highlight with a hint beside it. */
export function draw(d: DrawSpec) {
  const pad = d.shape === 'circle' ? 10 : d.shape === 'box' ? 6 : 2;
  const w = Math.max(28, nw(d.width)) + pad * 2, hgt = Math.max(24, nh(d.height)) + pad * 2;
  const left = nx(d.x + d.width / 2) - w / 2, top = ny(d.y + d.height / 2) - hgt / 2;
  const el = h('div', { class: `fx-draw ${d.shape}` });
  Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${hgt}px` });
  if (d.color) el.style.setProperty('--accent', d.color);
  const below = top < innerHeight * 0.55;
  if (d.shape === 'circle')
    el.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none"><path pathLength="1" d="M52 3 C86 1 99 24 97 51 C95 82 74 98 48 97 C19 96 2 77 3 48 C4 20 24 4 58 5"/></svg>`;
  if (d.shape === 'arrow')
    el.innerHTML = `<svg class="arrow" viewBox="0 0 60 70" style="${below ? 'top:100%' : 'bottom:100%;transform:scaleY(-1)'}"><path pathLength="1" d="M44 66 C40 40 34 24 24 6 M24 6 L12 22 M24 6 L40 17"/></svg>`;
  const text = [d.step ? `<b>${d.step}</b>` : '', esc(d.text ?? '')].join('');
  if (text) el.append(h('span', { class: `hint ${below ? 'below' : 'above'}${left > innerWidth * 0.65 ? ' right' : ''}${d.shape === 'arrow' ? ' far' : ''}` }));
  if (text) el.lastElementChild!.innerHTML = text;
  $('#fx').append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 400);
  }, (d.seconds ?? 12) * 1000);
}

export const clearDrawings = () => document.querySelectorAll('.fx-draw, .review').forEach((e) => e.remove());

/** "About to click Send": a countdown the user can cancel. */
export function review(label: string, seconds: number) {
  const el = h('div', { class: 'review' }, h('span', {}, 'About to click '), h('b', {}, label), h('small', {}, ' — move the mouse or press Esc twice to cancel'), h('i'));
  (el.querySelector('i') as HTMLElement).style.animationDuration = `${seconds}s`;
  $('#modal').append(el);
  setTimeout(() => el.remove(), seconds * 1000);
}

export function pointAt(x: number, y: number, label = '', seconds = 5) {
  const el = h('div', { class: 'fx-reticle' }, h('i'), h('i'), label ? h('span', {}, label) : null);
  el.style.left = `${nx(x)}px`;
  el.style.top = `${ny(y)}px`;
  $('#fx').append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 400);
  }, seconds * 1000);
}

/** Brief "scanning" sweep over every element the AI just read with UI Automation. */
export function scanFx(boxes: { x: number; y: number; width: number; height: number }[]) {
  const layer = h('div', { class: 'fx-scan' });
  for (const b of boxes) {
    const el = h('i');
    Object.assign(el.style, { left: `${nx(b.x)}px`, top: `${ny(b.y)}px`, width: `${nw(b.width)}px`, height: `${nh(b.height)}px` });
    layer.append(el);
  }
  $('#fx').append(layer);
  setTimeout(() => layer.remove(), 1600);
}

export function typingFx(text: string) {
  const el = h('div', { class: 'fx-typing' }, iconEl('keyboard', 14), ` ${text.length > 60 ? text.slice(0, 60) + '…' : text}`);
  $('#fx').append(el);
  setTimeout(() => el.remove(), 1800);
}

// ---------------- Confirmation ----------------
let pending: Promise<unknown> = Promise.resolve();
let cancelConfirm = () => {};
/** The task was stopped: an open question counts as "no". */
export const denyOpenConfirm = () => document.querySelector('.confirm') && cancelConfirm();

/** Serialized approve/deny dialog. Auto-denies after 60 s. */
export function confirmAction(title: string, detail: string): Promise<boolean> {
  const run = () =>
    new Promise<boolean>((resolve) => {
      const approve = h('button', { class: 'btn approve' }, 'Allow');
      const deny = h('button', { class: 'btn deny' }, 'Cancel');
      cancelConfirm = () => deny.click();
      const el = h(
        'div',
        { class: 'confirm', 'data-hit': true },
        h('div', { class: 'confirm-title' }, title),
        detail ? h('pre', { class: 'confirm-detail' }, detail) : null,
        h('div', { class: 'confirm-actions' }, deny, approve),
        h('i', { class: 'confirm-timer' }),
      );
      $('#modal').append(el);
      const done = (ok: boolean) => {
        clearTimeout(t);
        el.classList.add('out');
        setTimeout(() => el.remove(), 250);
        resolve(ok);
      };
      const t = setTimeout(() => done(false), 60000);
      approve.onclick = () => done(true);
      deny.onclick = () => done(false);
    });
  const p = pending.then(run);
  pending = p.catch(() => {});
  return p;
}

// ---------------- Subtitles ----------------
let userLine = '', aiLine = '';
let fadeTimer = 0;

export function subtitle(who: 'user' | 'ai', text: string, append = true) {
  if (who === 'user') userLine = append ? userLine + text : text;
  else aiLine = append ? aiLine + text : text;
  const el = $('#subs');
  el.innerHTML = `${userLine ? `<div class="sub-user">› ${esc(userLine.slice(-160))}</div>` : ''}${aiLine ? `<div class="sub-ai">${esc(aiLine.slice(-260))}</div>` : ''}`;
  el.classList.add('show');
  clearTimeout(fadeTimer);
}

export function subtitleTurnEnd() {
  clearTimeout(fadeTimer);
  fadeTimer = window.setTimeout(() => {
    $('#subs').classList.remove('show');
    userLine = aiLine = '';
  }, 7000);
}

export function subtitleNewUserTurn() {
  if (aiLine) {
    userLine = '';
    aiLine = '';
  }
}
