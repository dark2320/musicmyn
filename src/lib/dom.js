/** Cerceve kullanmadigimiz icin gereken minik DOM yardimcilari. */

/**
 * h('div.card#id', {onclick, ...attrs}, ...children)
 * Cocuk olarak string, Node, false/null (atlanir) veya dizi verilebilir.
 */
export function h(spec, props, ...children) {
  const m = String(spec).match(/^([a-zA-Z0-9-]+)?((?:[.#][^.#]+)*)$/);
  const tag = (m && m[1]) || 'div';
  const el = document.createElement(tag);
  if (m && m[2]) {
    for (const part of m[2].match(/[.#][^.#]+/g) || []) {
      if (part[0] === '.') el.classList.add(part.slice(1));
      else el.id = part.slice(1);
    }
  }
  // Ikinci argumanin props mu yoksa cocuk mu oldugunu ayirt et.
  // `props &&` kontrolu kullanilamaz: h('div', 0) gibi cagrilarda sayi 0 falsy
  // oldugu icin props sanilip sessizce yutuluyordu (istatistiklerde "0" yerine bos).
  const isProps = props !== null && props !== undefined && typeof props === 'object'
    && !(props instanceof Node) && !Array.isArray(props);
  if (!isProps) {
    if (props !== undefined) children.unshift(props);
    props = null;
  }
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className += (el.className ? ' ' : '') + v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false || c === '') continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function mount(el, ...children) {
  clear(el);
  append(el, children);
  return el;
}

export function svg(pathD, size = 24, extra = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('fill', extra.fill || 'currentColor');
  if (extra.stroke) {
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', extra.strokeWidth || 2);
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
  }
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', pathD);
  s.appendChild(p);
  return s;
}

export const ICONS = {
  play: 'M8 5.14v13.72a1 1 0 0 0 1.53.85l10.8-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14z',
  pause: 'M7 4h3.5v16H7zM13.5 4H17v16h-3.5z',
  skip: 'M5 4l10 8-10 8V4zm12 0h3v16h-3V4z',
  settings: 'M12 15.5A3.5 3.5 0 1 0 12 8.5a3.5 3.5 0 0 0 0 7zM19.4 13a7.6 7.6 0 0 0 .05-1 7.6 7.6 0 0 0-.05-1l2.1-1.6a.5.5 0 0 0 .12-.64l-2-3.46a.5.5 0 0 0-.6-.22l-2.47 1a7.3 7.3 0 0 0-1.74-1l-.37-2.63A.5.5 0 0 0 13.95 2h-4a.5.5 0 0 0-.49.42L9.1 5.05a7.3 7.3 0 0 0-1.75 1l-2.47-1a.5.5 0 0 0-.6.22l-2 3.46a.5.5 0 0 0 .12.64L4.5 11a7.9 7.9 0 0 0 0 2l-2.1 1.6a.5.5 0 0 0-.12.64l2 3.46c.12.22.38.3.6.22l2.47-1c.53.4 1.11.74 1.75 1l.37 2.63c.03.24.24.42.49.42h4c.25 0 .46-.18.49-.42l.37-2.63a7.3 7.3 0 0 0 1.74-1l2.47 1c.23.08.48 0 .6-.22l2-3.46a.5.5 0 0 0-.12-.64L19.4 13z',
  stats: 'M4 20h3V10H4v10zm6.5 0h3V4h-3v16zM17 20h3v-7h-3v7z',
  check: 'M20 6L9 17l-5-5',
  close: 'M18 6L6 18M6 6l12 12',
  back: 'M19 12H5m7-7l-7 7 7 7',
  music: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm12-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  spotify: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.59 14.42a.62.62 0 0 1-.86.21c-2.35-1.44-5.3-1.76-8.79-.97a.62.62 0 1 1-.28-1.22c3.81-.87 7.09-.5 9.72 1.11.3.18.39.57.21.87zm1.22-2.72a.78.78 0 0 1-1.07.26c-2.69-1.66-6.79-2.14-9.97-1.17a.78.78 0 1 1-.45-1.5c3.63-1.1 8.15-.57 11.24 1.34.36.22.48.7.25 1.07zm.11-2.84C14.7 8.94 9.4 8.76 6.32 9.7a.93.93 0 1 1-.54-1.79c3.54-1.07 9.39-.86 13.09 1.34a.94.94 0 0 1-.95 1.61z',
  soundcloud: 'M1.5 14.5a.5.5 0 0 0 .5-.5v-3a.5.5 0 0 0-1 0v3a.5.5 0 0 0 .5.5zm2-1a.5.5 0 0 0 .5-.5V9a.5.5 0 0 0-1 0v4a.5.5 0 0 0 .5.5zm2 1a.5.5 0 0 0 .5-.5V8a.5.5 0 0 0-1 0v6a.5.5 0 0 0 .5.5zm2 0a.5.5 0 0 0 .5-.5V7a.5.5 0 0 0-1 0v7a.5.5 0 0 0 .5.5zM10 16h8.5a3.5 3.5 0 0 0 0-7c-.3 0-.6.04-.88.11A5.5 5.5 0 0 0 10 6.5V16z',
  shuffle: 'M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5',
  heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  mic: 'M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v4M8 23h8',
  package: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z M3.3 7L12 12l8.7-5M12 22V12',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  volume: 'M11 5L6 9H2v6h4l5 4V5zM19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.08',
  trophy: 'M8 21h8m-4-4v4M7 4h10v5a5 5 0 0 1-10 0V4zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3',
  refresh: 'M23 4v6h-6M1 20v-6h6M20.5 9A9 9 0 0 0 5.6 5.6L1 10m22 4l-4.6 4.4A9 9 0 0 1 3.5 15',
  eye: 'M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M17.94 17.94A10.1 10.1 0 0 1 12 20c-7 0-11-8-11-8a18.5 18.5 0 0 1 5.06-5.94M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22M9.9 9.9a3 3 0 0 0 4.2 4.2',
};

export function icon(name, size = 20, stroked = true) {
  const filled = ['play', 'pause', 'skip', 'settings', 'stats', 'spotify', 'soundcloud'];
  return svg(ICONS[name] || ICONS.music, size, filled.includes(name) ? {} : { stroke: true, strokeWidth: 2 });
}

/** DOM'a hic dokunmadan bir sonraki cerceveyi bekle (gecis animasyonlari icin). */
export const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
