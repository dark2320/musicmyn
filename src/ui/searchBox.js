/**
 * Tahmin arama kutusu.
 *
 * Gereksinimler:
 *  - Ilk harften itibaren oneri gosterir (kelime tamamlanmasini beklemez).
 *  - Yalnizca AKTIF HAVUZDAKI sarkilari arar; oyunda cikamayacak bir sarki
 *    asla onerilmez.
 *  - Tamamen yerel calisir; debounce yok cunku arama zaten <1ms suruyor.
 */

import { h, clear, icon } from '../lib/dom.js';
import { search, highlight } from '../lib/search.js';
import { t } from '../i18n.js';

const LIMIT = 8;

export function createSearchBox({ index, placeholder, onPick, onSubmit, disabled }) {
  let results = [];
  let active = -1;
  let selected = null;
  let open = false;
  let idx = index;

  const input = h('input.search-input', {
    type: 'text',
    placeholder: placeholder || t('guessPlaceholder'),
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    role: 'combobox',
  });
  if (disabled) input.disabled = true;

  const clearBtn = h('button.search-clear', { type: 'button', 'aria-label': 'temizle', title: 'temizle' }, icon('close', 16));
  clearBtn.style.display = 'none';

  const list = h('div.suggest', { role: 'listbox' });
  list.style.display = 'none';

  const el = h('div.search', input, clearBtn, list);

  /* ------------------------------- render ------------------------------- */

  function renderList() {
    clear(list);
    if (!results.length) {
      list.appendChild(h('div.suggest-empty', t('noMatch')));
      return;
    }
    const q = input.value;
    results.forEach((r, i) => {
      const tr = r.track;
      const artNode = tr.art
        ? h('img.art', { src: tr.art, alt: '', loading: 'lazy' })
        : h('div.art.ph', icon('music', 16));

      const hl = (text) => highlight(text, q).map((p) => (p.m ? h('mark', p.t) : document.createTextNode(p.t)));

      const item = h('button.suggest-item', {
        type: 'button',
        role: 'option',
        'aria-selected': i === active ? 'true' : 'false',
        class: i === active ? 'on' : '',
        style: { animationDelay: Math.min(i * 22, 130) + 'ms' },
        onmousedown: (e) => { e.preventDefault(); pick(i); },   // blur'dan once yakala
        onmouseenter: () => setActive(i, false),
      },
        artNode,
        h('div.meta',
          h('div.st', ...hl(tr.title)),
          h('div.sa', ...hl(tr.artist || (tr.artists || []).join(', '))),
          // Eslesme album adindan geldiyse hangi albumden oldugunu goster,
          // yoksa kullanici neden bu sarkinin listelendigini anlamaz.
          r.viaAlbum && tr.album
            ? h('div.sal', h('span.tag', t('albumMatch')), ...hl(tr.album))
            : null,
        ),
      );
      list.appendChild(item);
    });
    list.appendChild(h('div.suggest-hint',
      h('span', h('kbd', '↑↓'), ' gez'),
      h('span', h('kbd', 'Enter'), ' sec'),
      h('span', h('kbd', 'Esc'), ' kapat'),
    ));
  }

  function setActive(i, scroll = true) {
    active = i;
    const items = list.querySelectorAll('.suggest-item');
    items.forEach((n, k) => {
      n.classList.toggle('on', k === i);
      n.setAttribute('aria-selected', k === i ? 'true' : 'false');
    });
    if (scroll && i >= 0 && items[i]) items[i].scrollIntoView({ block: 'nearest' });
  }

  function place() {
    // Varsayilan olarak yukari acilir (kutu ekranin altinda). Yer yoksa asagi cevir.
    const rect = input.getBoundingClientRect();
    const spaceAbove = rect.top;
    const spaceBelow = window.innerHeight - rect.bottom;
    list.classList.toggle('below', spaceAbove < 220 && spaceBelow > spaceAbove);
  }

  function show() {
    if (open) return;
    open = true;
    list.style.display = '';
    input.setAttribute('aria-expanded', 'true');
    place();
  }

  function hide() {
    if (!open) return;
    open = false;
    list.style.display = 'none';
    input.setAttribute('aria-expanded', 'false');
    active = -1;
  }

  function refresh() {
    const q = input.value.trim();
    clearBtn.style.display = q ? '' : 'none';
    if (!q) { results = []; hide(); return; }
    results = search(idx, q, LIMIT);
    active = results.length ? 0 : -1;
    renderList();
    show();
  }

  function pick(i) {
    const r = results[i];
    if (!r) return;
    selected = r.track;
    input.value = `${r.track.title} — ${r.track.artist || (r.track.artists || []).join(', ')}`;
    clearBtn.style.display = '';
    hide();
    input.focus();
    if (onPick) onPick(r.track);
  }

  function submit() {
    // Kullanici listeden secmediyse en iyi sonucu kabul et - yazip Enter'a basmak yetsin.
    if (!selected && results.length) { pick(0); }
    if (!selected) return false;
    const track = selected;
    if (onSubmit) onSubmit(track);
    return true;
  }

  /* ------------------------------ olaylar ------------------------------ */

  input.addEventListener('input', () => { selected = null; refresh(); });
  input.addEventListener('focus', () => { if (input.value.trim()) refresh(); });
  input.addEventListener('blur', () => { setTimeout(hide, 120); });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open && input.value.trim()) { refresh(); return; }
      if (results.length) setActive((active + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length) setActive((active - 1 + results.length) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && active >= 0) pick(active);
      else submit();
    } else if (e.key === 'Escape') {
      if (open) { e.stopPropagation(); hide(); }
      else if (input.value) { e.stopPropagation(); reset(); }
    } else if (e.key === 'Tab' && open && active >= 0) {
      e.preventDefault();
      pick(active);
    }
  });

  clearBtn.addEventListener('click', () => { reset(); input.focus(); });

  function reset() {
    input.value = '';
    selected = null;
    results = [];
    clearBtn.style.display = 'none';
    hide();
  }

  window.addEventListener('resize', () => { if (open) place(); });

  return {
    el,
    input,
    focus: () => input.focus(),
    reset,
    submit,
    get selected() { return selected; },
    get hasText() { return !!input.value.trim(); },
    setIndex: (newIndex) => { idx = newIndex; if (open) refresh(); },
    setDisabled: (d) => { input.disabled = !!d; if (d) hide(); },
  };
}
