/** Bildirimler ve modal pencereler. */

import { h, icon, $ } from '../lib/dom.js';

let toastSeq = 0;

export function toast(message, kind = '', ms = 3200) {
  const root = $('#toasts');
  if (!root) return;
  const id = ++toastSeq;
  const el = h('div.toast' + (kind ? '.' + kind : ''), { dataset: { id } }, message);
  root.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .2s, transform .2s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    setTimeout(() => el.remove(), 220);
  }, ms);
  // Ust uste yiginmasin.
  while (root.children.length > 3) root.firstChild.remove();
}

/**
 * @param {{title:string, body:Node|Node[], onClose?:Function}} opts
 * @returns {{close:Function, el:HTMLElement}}
 */
export function modal({ title, body, onClose }) {
  const root = $('#modal-root');
  const closeBtn = h('button.iconbtn', { type: 'button', 'aria-label': 'kapat' }, icon('close', 18));
  const box = h('div.modal', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div.modal-head', h('h3', title), closeBtn),
    h('div.modal-body', body),
  );
  const back = h('div.modal-back', box);

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    back.style.transition = 'opacity .16s';
    back.style.opacity = '0';
    setTimeout(() => back.remove(), 170);
    document.removeEventListener('keydown', onKey, true);
    if (onClose) onClose();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  }

  closeBtn.addEventListener('click', close);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey, true);

  root.appendChild(back);
  setTimeout(() => closeBtn.focus(), 40);
  return { close, el: box };
}

/** Basit onay penceresi (window.confirm yerine - tasarima uyumlu). */
export function confirmDialog({ title, message, confirmText, danger }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); m.close(); } };
    const yes = h('button.btn' + (danger ? '.danger' : '.primary'), { type: 'button' }, confirmText || 'Tamam');
    const no = h('button.btn.ghost', { type: 'button' }, 'Vazgec');
    yes.addEventListener('click', () => finish(true));
    no.addEventListener('click', () => finish(false));
    const m = modal({
      title,
      body: [h('p.muted', { style: { margin: '0 0 20px', lineHeight: '1.6', fontSize: '.9rem' } }, message),
        h('div.row', no, yes)],
      onClose: () => finish(false),
    });
  });
}
